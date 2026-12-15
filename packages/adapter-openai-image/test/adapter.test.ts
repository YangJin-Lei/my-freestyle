import { createHash } from "node:crypto";
import type {
  AssetInfo,
  AssetStore,
  JobRecord,
  JobStatus,
  JobStore,
  JobUpdate,
  StoredAsset,
} from "@freestyle/core";
import { describe, expect, it } from "vitest";
import {
  createOpenAIImageGenerator,
  DEFAULT_OPENAI_IMAGE_MODEL,
  type OpenAIImageGeneratorOptions,
} from "../src/index";

interface FetchCall {
  readonly url: string;
  readonly init?: RequestInit;
}

function fakeFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: FetchCall[]; fetchImpl: typeof fetch } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return await handler(url, init);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function options(fetchImpl: typeof fetch): OpenAIImageGeneratorOptions {
  return {
    id: "test-provider",
    label: "Test",
    baseURL: "https://api.example.com/v1/",
    model: "test-image",
    apiKey: "secret",
    fetch: fetchImpl,
  };
}

function memoryAssetStore(): AssetStore & { items: Map<string, StoredAsset> } {
  const items = new Map<string, StoredAsset>();
  let seq = 0;
  return {
    items,
    async put(bytes, mime) {
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const id = `asset-${++seq}`;
      const info: AssetInfo = {
        id,
        mime,
        bytes: bytes.byteLength,
        sha256,
        createdAt: new Date().toISOString(),
        url: `/api/assets/${id}`,
      };
      items.set(id, { info, bytes });
      return info;
    },
    async get(id) {
      return items.get(id);
    },
  };
}

describe("createOpenAIImageGenerator", () => {
  it("发送 generations 请求并解析 base64 结果", async () => {
    const imageBase64 = Buffer.from("image-bytes").toString("base64");
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: imageBase64 }] }),
    );
    const generator = createOpenAIImageGenerator(options(fetchImpl));

    const images = await generator.generate({
      prompt: "virtual try on",
      references: [
        {
          id: "subject",
          kind: "user_photo",
          uri: "data:image/jpeg;base64,AAAA",
        },
      ],
      tier: 1,
    });

    expect(calls[0]?.url).toBe("https://api.example.com/v1/images/generations");
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("test-image");
    expect(body.prompt).toBe("virtual try on");
    expect(body.image).toBe("data:image/jpeg;base64,AAAA");
    expect(images).toEqual([{ mime: "image/png", base64: imageBase64 }]);
  });

  it("下载 URL 结果并转成 base64", async () => {
    const { calls, fetchImpl } = fakeFetch((url) => {
      if (url.endsWith("/images/generations")) {
        return Response.json({ data: [{ url: "https://cdn.example.com/result.jpg" }] });
      }
      return new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/jpeg" },
      });
    });
    const generator = createOpenAIImageGenerator(options(fetchImpl));

    const images = await generator.generate({ prompt: "look", tier: 1 });

    expect(calls).toHaveLength(2);
    expect(images[0]).toEqual({
      mime: "image/jpeg",
      base64: Buffer.from([1, 2, 3]).toString("base64"),
    });
  });

  it("edits 模式使用 multipart 上传参考图", async () => {
    const imageBase64 = Buffer.from("edited").toString("base64");
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: imageBase64 }] }),
    );
    const generator = createOpenAIImageGenerator({
      ...options(fetchImpl),
      mode: "edits",
    });

    await generator.generate({
      prompt: "hairstyle",
      references: [
        {
          id: "portrait",
          kind: "user_photo",
          uri: "data:image/png;base64,AAAA",
        },
      ],
      tier: 1,
    });

    expect(calls[0]?.url).toBe("https://api.example.com/v1/images/edits");
    const form = calls[0]?.init?.body;
    expect(form).toBeInstanceOf(FormData);
    const data = form as FormData;
    expect(data.get("prompt")).toBe("hairstyle");
    expect(data.getAll("image[]")).toHaveLength(1);
  });

  it("gpt-image edits 支持多参考图 image[]、1024x1536 竖屏与 quality 透传", async () => {
    const imageBase64 = Buffer.from("gpt-tryon").toString("base64");
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: imageBase64 }], output_format: "webp" }),
    );
    const generator = createOpenAIImageGenerator({
      baseURL: "https://api.openai.com/v1",
      apiKey: "secret",
      mode: "edits",
      quality: "medium",
      fetch: fetchImpl,
    });
    expect(generator.model).toBe(DEFAULT_OPENAI_IMAGE_MODEL);

    const images = await generator.generate({
      prompt: "virtual try-on with composite reference",
      references: [
        { id: "person", kind: "user_photo", uri: "data:image/jpeg;base64,AQID" },
        { id: "garment", kind: "product", uri: "data:image/webp;base64,BAUG" },
        { id: "composite", kind: "reference", uri: "data:image/png;base64,BwgJ" },
      ],
      mask: { id: "mask", kind: "reference", uri: "data:image/png;base64,AAEC" },
      params: {
        width: 1024,
        height: 1536,
        extra: { quality: "high", output_format: "webp" },
      },
      tier: 2,
    });

    const data = calls[0]?.init?.body as FormData;
    expect(data.get("model")).toBe("gpt-image-2.6-sunburst");
    expect(data.get("size")).toBe("1024x1536");
    expect(data.getAll("size")).toHaveLength(1);
    expect(data.get("quality")).toBe("high");
    expect(data.getAll("quality")).toHaveLength(1);
    expect(data.get("output_format")).toBe("webp");

    const uploads = data.getAll("image[]");
    expect(uploads).toHaveLength(3);
    expect((uploads[0] as File).type).toBe("image/jpeg");
    expect((uploads[0] as File).name).toBe("reference-1.jpg");
    expect((uploads[1] as File).type).toBe("image/webp");
    expect((uploads[1] as File).name).toBe("reference-2.webp");
    expect((uploads[2] as File).type).toBe("image/png");
    expect((uploads[2] as File).name).toBe("reference-3.png");
    expect((data.get("mask") as File).name).toBe("mask.png");

    expect(images).toEqual([{ mime: "image/webp", base64: imageBase64 }]);
  });

  it.each([
    [900, 900, 1],
    [900, 1200, 3 / 4],
    [900, 1600, 9 / 16],
  ])("按源图 %s×%s 寻找保持宽高比的合法 16 像素对齐输出", async (width, height, ratio) => {
    const { calls, fetchImpl } = fakeFetch(() => Response.json({ data: [{ b64_json: "AAAA" }] }));
    const gen = createOpenAIImageGenerator({
      ...options(fetchImpl),
      model: DEFAULT_OPENAI_IMAGE_MODEL,
      size: "1024x1536",
    });
    const params = { width, height };
    const execution = gen.resolveOptions?.(params);
    await gen.generate({ prompt: "look", tier: 1, params, execution });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.size).toBe(execution?.size);
    const [w, h] = String(body.size).split("x").map(Number);
    expect(w % 16).toBe(0);
    expect(h % 16).toBe(0);
    expect(w / h).toBeCloseTo(ratio, 4);
  });

  it("edits 支持 9:16 aspectRatio 自动映射为 1024x1536 且不透传未知字段", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }),
    );
    const generator = createOpenAIImageGenerator({
      ...options(fetchImpl),
      model: "gpt-image-1.5",
      mode: "edits",
    });

    await generator.generate({
      prompt: "portrait look",
      references: [{ id: "p", kind: "user_photo", uri: "data:image/png;base64,AAAA" }],
      params: { extra: { aspectRatio: "9:16", quality: "high" } },
      tier: 1,
    });

    const data = calls[0]?.init?.body as FormData;
    expect(data.get("model")).toBe("gpt-image-1.5");
    expect(data.get("size")).toBe("1024x1536");
    expect(data.get("quality")).toBe("high");
    expect(data.has("aspectRatio")).toBe(false);
    expect(data.has("complexity")).toBe(false);
  });

  it("gpt-image-2.6-sunburst + complexity 在 edits 与 generations 均正确透传且不重复", async () => {
    const { calls: editCalls, fetchImpl: editFetch } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: Buffer.from("edit-ok").toString("base64") }] }),
    );
    const editGenerator = createOpenAIImageGenerator({
      ...options(editFetch),
      model: "gpt-image-2.6-sunburst",
      mode: "edits",
      complexity: "low",
      extra: { complexity: "high", output_format: "png" },
    });

    await editGenerator.generate({
      prompt: "try-on",
      references: [{ id: "p", kind: "user_photo", uri: "data:image/png;base64,AAAA" }],
      tier: 1,
    });

    const editForm = editCalls[0]?.init?.body as FormData;
    expect(editForm.get("model")).toBe("gpt-image-2.6-sunburst");
    expect(editForm.get("complexity")).toBe("low");
    expect(editForm.getAll("complexity")).toHaveLength(1);
    expect(editForm.get("output_format")).toBe("png");

    const { calls: genCalls, fetchImpl: genFetch } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: Buffer.from("gen-ok").toString("base64") }] }),
    );
    const genGenerator = createOpenAIImageGenerator({
      ...options(genFetch),
      model: "gpt-image-2.6-sunburst",
      mode: "generations",
      extra: { complexity: "low" },
    });

    await genGenerator.generate({ prompt: "try-on json", tier: 1 });
    const genBody = JSON.parse(String(genCalls[0]?.init?.body)) as Record<string, unknown>;
    expect(genBody.model).toBe("gpt-image-2.6-sunburst");
    expect(genBody.complexity).toBe("low");
  });

  it("未配置 complexity 时请求体与 FormData 均不包含该字段", async () => {
    const { calls: genCalls, fetchImpl: genFetch } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }),
    );
    const genGenerator = createOpenAIImageGenerator({
      ...options(genFetch),
      model: "gpt-image-1",
      mode: "generations",
      extra: { complexity: "" },
    });

    await genGenerator.generate({ prompt: "compat", tier: 1 });
    const genBody = JSON.parse(String(genCalls[0]?.init?.body)) as Record<string, unknown>;
    expect("complexity" in genBody).toBe(false);

    const { calls: editCalls, fetchImpl: editFetch } = fakeFetch(() =>
      Response.json({ data: [{ b64_json: Buffer.from("ok").toString("base64") }] }),
    );
    const editGenerator = createOpenAIImageGenerator({
      ...options(editFetch),
      model: "gpt-image-1",
      mode: "edits",
    });

    await editGenerator.generate({
      prompt: "compat edit",
      references: [{ id: "p", kind: "user_photo", uri: "data:image/png;base64,AAAA" }],
      tier: 1,
    });
    const editForm = editCalls[0]?.init?.body as FormData;
    expect(editForm.has("complexity")).toBe(false);
  });

  it("非 2xx 响应转换为带状态的错误并脱敏 API Key", async () => {
    const { fetchImpl } = fakeFetch(
      () =>
        new Response(JSON.stringify({ error: { message: "quota exceeded for secret" } }), {
          status: 429,
        }),
    );
    const generator = createOpenAIImageGenerator(options(fetchImpl));

    await expect(generator.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "rate_limit",
      status: 429,
      retryable: true,
      message: "rate_limit",
    });
  });
});

function memoryJobStore(): JobStore & { records: Map<string, JobRecord> } {
  const records = new Map<string, JobRecord>();
  let seq = 0;
  const now = () => new Date().toISOString();
  return {
    records,
    async create(kind, payload) {
      const record: JobRecord = {
        id: `job-${++seq}`,
        kind,
        status: "pending" as JobStatus,
        payload,
        attempts: 0,
        createdAt: now(),
        updatedAt: now(),
      };
      records.set(record.id, record);
      return record;
    },
    async update(id, patch: JobUpdate) {
      const existing = records.get(id);
      if (!existing) {
        return;
      }
      records.set(id, {
        ...existing,
        status: patch.status ?? existing.status,
        result: patch.result ?? existing.result,
        attempts: patch.attempts ?? existing.attempts,
        updatedAt: now(),
      });
    },
    async get(id) {
      return records.get(id);
    },
    async list() {
      return [...records.values()];
    },
    async failInterrupted() {
      return 0;
    },
  };
}

describe("submit/poll 持久化", () => {
  it("注入 JobStore 后 submit 立即返回，poll 轮询到结果", async () => {
    const imageBase64 = Buffer.from("image-bytes").toString("base64");
    const { fetchImpl } = fakeFetch(() => Response.json({ data: [{ b64_json: imageBase64 }] }));
    const jobs = memoryJobStore();
    const generator = createOpenAIImageGenerator({ ...options(fetchImpl), jobs });

    const job = await generator.submit({ prompt: "try-on", tier: 1 });
    expect(job.id).toBe("job-1");

    let result = await generator.poll(job);
    for (let i = 0; i < 50 && result.status === "pending"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      result = await generator.poll(job);
    }

    expect(result.status).toBe("succeeded");
    const stored = jobs.records.get(job.id);
    expect(stored?.kind).toBe("image_generate");
    expect(stored?.status).toBe("succeeded");
    expect(result.status === "succeeded" && result.images[0]?.uri).toContain(imageBase64);
    expect(JSON.stringify(stored)).not.toContain(imageBase64);
    const restarted = createOpenAIImageGenerator({ ...options(fetchImpl), jobs });
    expect(await restarted.poll(job)).toMatchObject({
      status: "failed",
      error: "job_image_not_persisted",
    });
  });

  it("edits 兼容 b64_json 解码落盘与 url 审计下载转存到 AssetStore", async () => {
    const b64Bytes = Uint8Array.from([1, 2, 3, 4]);
    const urlBytes = Uint8Array.from([5, 6, 7, 8]);
    const assets = memoryAssetStore();
    const jobs = memoryJobStore();

    const { calls, fetchImpl } = fakeFetch((url) => {
      if (url.endsWith("/images/edits")) {
        return Response.json({
          data: [
            { b64_json: Buffer.from(b64Bytes).toString("base64") },
            { url: "https://cdn.example.com/edit-2.jpg" },
          ],
        });
      }
      return new Response(urlBytes, { headers: { "content-type": "image/jpeg" } });
    });

    const generator = createOpenAIImageGenerator({
      ...options(fetchImpl),
      mode: "edits",
      assets,
      jobs,
    });

    const job = await generator.submit({
      prompt: "try-on dual output",
      references: [{ id: "p", kind: "user_photo", uri: "data:image/png;base64,AAAA" }],
      tier: 1,
    });

    let result = await generator.poll(job);
    for (let i = 0; i < 50 && result.status === "pending"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      result = await generator.poll(job);
    }

    expect(calls).toHaveLength(2);
    expect(result.status).toBe("succeeded");
    if (result.status === "succeeded") {
      expect(result.images).toEqual([
        { id: "asset-1", kind: "reference", uri: "/api/assets/asset-1" },
        { id: "asset-2", kind: "reference", uri: "/api/assets/asset-2" },
      ]);
    }
    expect(new Uint8Array((await assets.get("asset-1"))?.bytes ?? [])).toEqual(b64Bytes);
    expect((await assets.get("asset-2"))?.info.mime).toBe("image/jpeg");
  });
});
