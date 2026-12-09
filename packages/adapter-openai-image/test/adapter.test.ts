import type { JobRecord, JobStatus, JobStore, JobUpdate } from "@freestyle/core";
import { describe, expect, it } from "vitest";
import { createOpenAIImageGenerator, type OpenAIImageGeneratorOptions } from "../src/index";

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

  it("非 2xx 响应转换为带状态的错误", async () => {
    const { fetchImpl } = fakeFetch(
      () => new Response(JSON.stringify({ error: { message: "quota exceeded" } }), { status: 429 }),
    );
    const generator = createOpenAIImageGenerator(options(fetchImpl));

    await expect(generator.generate({ prompt: "x", tier: 1 })).rejects.toThrow(
      /image_generation_failed:429:quota exceeded/,
    );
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
  });
});
