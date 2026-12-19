import { createHash } from "node:crypto";
import type {
  AssetInfo,
  AssetStore,
  HttpClient,
  HttpRequest,
  JobRecord,
  JobStatus,
  JobStore,
  JobUpdate,
  StoredAsset,
} from "@freestyle/core";
import { describe, expect, it } from "vitest";
import {
  createOpenRouterImageGenerator,
  DEFAULT_OPENROUTER_BASE_URL,
  DEFAULT_OPENROUTER_IMAGE_MODEL,
  DEFAULT_OPENROUTER_TITLE,
  OpenRouterImageError,
  type OpenRouterImageGeneratorOptions,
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

function fakeHttpClient(
  handler: (
    req: HttpRequest,
  ) => { status: number; body: string } | Promise<{ status: number; body: string }>,
): { calls: HttpRequest[]; http: HttpClient } {
  const calls: HttpRequest[] = [];
  const http: HttpClient = {
    async request(req) {
      calls.push(req);
      const res = await handler(req);
      return {
        status: res.status,
        headers: { "content-type": "application/json" },
        body: res.body,
      };
    },
  };
  return { calls, http };
}

function memoryAssetStore(): AssetStore & { items: Map<string, StoredAsset> } {
  const items = new Map<string, StoredAsset>();
  let seq = 0;
  return {
    items,
    async put(bytes, mime) {
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      for (const existing of items.values()) {
        if (existing.info.sha256 === sha256) {
          return existing.info;
        }
      }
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

function memoryJobStore(): JobStore & {
  records: Map<string, JobRecord>;
  transitions: Array<{ id: string; status: JobStatus | undefined }>;
} {
  const records = new Map<string, JobRecord>();
  const transitions: Array<{ id: string; status: JobStatus | undefined }> = [];
  let seq = 0;
  const now = () => new Date().toISOString();
  return {
    records,
    transitions,
    async create(kind, payload) {
      const id = `job-${++seq}`;
      const record: JobRecord = {
        id,
        kind,
        status: "pending",
        payload,
        attempts: 0,
        createdAt: now(),
        updatedAt: now(),
      };
      records.set(id, record);
      transitions.push({ id, status: "pending" });
      return record;
    },
    async update(id, patch: JobUpdate) {
      const current = records.get(id);
      if (!current) {
        return;
      }
      const updated: JobRecord = {
        ...current,
        status: patch.status ?? current.status,
        result: patch.result ?? current.result,
        attempts: patch.attempts ?? current.attempts,
        updatedAt: now(),
      };
      records.set(id, updated);
      transitions.push({ id, status: patch.status });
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

function makeGenerator(
  overrides: Partial<OpenRouterImageGeneratorOptions> = {},
): ReturnType<typeof createOpenRouterImageGenerator> {
  return createOpenRouterImageGenerator({
    apiKey: "sk-or-secret-test-key",
    ...overrides,
  });
}

describe("@freestyle/adapter-openrouter-image", () => {
  it.each([
    [undefined, undefined],
    ["auto", undefined],
    ["unsupported", undefined],
    ["low", "low"],
    ["medium", "medium"],
    ["high", "high"],
  ])("GPT Image 2.6 complexity=%s 仅在合法值时嵌套发送", async (complexity, expected) => {
    const { calls, fetchImpl } = fakeFetch(() => Response.json({ data: [{ b64_json: "AAAA" }] }));
    const generator = makeGenerator({
      model: "openai/gpt-image-2.6-sunburst",
      fetch: fetchImpl,
      extra: { provider: { only: ["openai"], options: { openai: { complexity } } } },
    });
    expect(generator.resolveOptions?.()?.complexity).toBe(expected);
    expect(generator.resolveOptions?.({ defaultComplexity: "low" }).complexity).toBe(
      complexity === undefined ? "low" : expected,
    );
    await generator.generate({ prompt: "look", tier: 1 });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).not.toHaveProperty("complexity");
    expect(body.provider.only).toEqual(["openai"]);
    if (expected) {
      expect(body).toHaveProperty("provider.options.openai.complexity", expected);
    } else {
      expect(body).not.toHaveProperty("provider.options.openai.complexity");
    }
  });

  it("Flare 未指定 complexity 时省略该字段，预解析规格也不能传入非法值", async () => {
    const { calls, fetchImpl } = fakeFetch(() => Response.json({ data: [{ b64_json: "AAAA" }] }));
    const generator = makeGenerator({ model: "openai/gpt-image-2.6-flare", fetch: fetchImpl });
    await generator.generate({ prompt: "look", tier: 1 });
    await generator.generate({ prompt: "look", tier: 1, execution: { complexity: "auto" } });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const body = JSON.parse(String(call.init?.body));
      expect(body).not.toHaveProperty("complexity");
      expect(body).not.toHaveProperty("provider.options.openai.complexity");
    }
  });

  it("GPT Image 2.6 使用画幅参数、保持引用顺序并嵌套 complexity", async () => {
    const assets = memoryAssetStore();
    const subjectAsset = await assets.put(Buffer.from("subject-png"), "image/png");
    const compositeAsset = await assets.put(Buffer.from("composite-webp"), "image/webp");
    const shoesAsset = await assets.put(Buffer.from("shoes-jpeg"), "image/jpeg");

    const { calls, fetchImpl } = fakeFetch(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                b64_json: Buffer.from("generated-tryon").toString("base64"),
                media_type: "image/webp",
              },
            ],
            usage: { cost: 0.043 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const generator = makeGenerator({
      model: "openai/gpt-image-2.6-sunburst",
      aspectRatio: "9:16",
      quality: "medium",
      referer: "https://my-freestyle.local",
      extra: { resolution: "2K", complexity: "low", provider: { allow_fallbacks: false } },
      assets,
      fetch: fetchImpl,
    });

    expect(generator.model).toBe(DEFAULT_OPENROUTER_IMAGE_MODEL);

    const images = await generator.generate({
      prompt: "virtual try-on with coat and boots",
      tier: 1,
      references: [
        { id: "subject", kind: "subject", uri: subjectAsset.url },
        { id: "composite", kind: "reference", uri: `asset://${compositeAsset.id}` },
        {
          id: "top",
          kind: "garment",
          uri: `data:image/png;base64,${Buffer.from("top-garment").toString("base64")}`,
        },
        { id: "shoes", kind: "garment", uri: shoesAsset.url },
      ],
      params: {
        extra: {
          resolution: "4K",
          aspect_ratio: "9:16",
          complexity: "medium",
        },
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${DEFAULT_OPENROUTER_BASE_URL}/images`);

    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-or-secret-test-key");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["X-Title"]).toBe(DEFAULT_OPENROUTER_TITLE);
    expect(headers["HTTP-Referer"]).toBe("https://my-freestyle.local");

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("openai/gpt-image-2.6-sunburst");
    expect(body.aspect_ratio).toBe("9:16");
    expect(body.quality).toBe("medium");
    expect(body.provider).toEqual({
      allow_fallbacks: false,
      options: { openai: { complexity: "medium" } },
    });
    expect(body).not.toHaveProperty("size");
    expect(body).not.toHaveProperty("complexity");
    expect(body).not.toHaveProperty("aspectRatio");
    expect(body).not.toHaveProperty("resolution");
    expect(body).not.toHaveProperty("response_format");

    expect(body.input_references).toEqual([
      {
        type: "image_url",
        image_url: {
          url: `data:image/png;base64,${Buffer.from("subject-png").toString("base64")}`,
        },
      },
      {
        type: "image_url",
        image_url: {
          url: `data:image/webp;base64,${Buffer.from("composite-webp").toString("base64")}`,
        },
      },
      {
        type: "image_url",
        image_url: {
          url: `data:image/png;base64,${Buffer.from("top-garment").toString("base64")}`,
        },
      },
      {
        type: "image_url",
        image_url: {
          url: `data:image/jpeg;base64,${Buffer.from("shoes-jpeg").toString("base64")}`,
        },
      },
    ]);

    expect(images).toHaveLength(1);
    expect(images[0]?.mime).toBe("image/webp");
    expect(Buffer.from(images[0]?.base64 ?? "", "base64").toString()).toBe("generated-tryon");
    expect(images[0]?.meta).toEqual({ cost: 0.043, usage: { cost: 0.043 } });
  });

  it.each([
    [900, 900, "1:1"],
    [900, 1200, "3:4"],
    [900, 1600, "9:16"],
  ])("GPT Image 2.6 保留源图 %s×%s 的宽高比", async (width, height, aspectRatio) => {
    const { calls, fetchImpl } = fakeFetch(() => Response.json({ data: [{ b64_json: "AAAA" }] }));
    const generator = makeGenerator({
      model: "openai/gpt-image-2.6-flare",
      size: "1024x1536",
      fetch: fetchImpl,
    });
    await generator.generate({ prompt: "look", tier: 1, params: { width, height } });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.aspect_ratio).toBe(aspectRatio);
    expect(body).not.toHaveProperty("size");
    expect(generator.maxReferences).toBe(16);
    const frame = generator.resolveOptions?.({ width, height }).estimatedDimensions;
    expect(frame).toBeDefined();
    expect(Math.max(frame?.width ?? 0, frame?.height ?? 0)).toBe(width === height ? 1024 : 1536);
  });

  it("旧版 OpenAI 模型保留互斥的标准像素档", async () => {
    const { calls, fetchImpl } = fakeFetch(() => Response.json({ data: [{ b64_json: "AAAA" }] }));
    const generator = makeGenerator({ model: "openai/gpt-image-1.5", fetch: fetchImpl });
    await generator.generate({ prompt: "look", tier: 1, params: { width: 900, height: 1200 } });
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.size).toBe("1024x1536");
    expect(body).not.toHaveProperty("aspect_ratio");
  });

  it("google/* 模型走 aspect_ratio 与 resolution 路径，严禁同时发送像素级 size", async () => {
    const { calls, fetchImpl } = fakeFetch(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ b64_json: Buffer.from("nano-banana-3-img").toString("base64") }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const generator = makeGenerator({
      model: "google/gemini-nano-banana-3",
      size: "1024x1536",
      aspectRatio: "9:16",
      resolution: "2K",
      quality: "high",
      extra: { complexity: "high", provider: { options: { openai: { complexity: "low" } } } },
      fetch: fetchImpl,
    });

    const images = await generator.generate({
      prompt: "editorial portrait try-on",
      tier: 1,
      params: {
        extra: { size: "1024x1536" },
      },
    });

    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("google/gemini-nano-banana-3");
    expect(body.aspect_ratio).toBe("9:16");
    expect(body.resolution).toBe("2K");
    expect(body).not.toHaveProperty("quality");
    expect(body).not.toHaveProperty("complexity");
    expect(body.provider).not.toHaveProperty("options.openai.complexity");
    expect(generator.maxReferences).toBe(14);
    expect(body).not.toHaveProperty("size");
    expect(images[0]?.mime).toBe("image/png");
  });

  it("兼容 data[0].url 回退响应并经审计 fetch 下载图片", async () => {
    const { calls, fetchImpl } = fakeFetch(async (url) => {
      if (url.endsWith("/images")) {
        return new Response(
          JSON.stringify({
            data: [{ url: "https://cdn.openrouter.ai/generated/out.jpg" }],
            usage: { cost: 0.013 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(Uint8Array.from([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    });

    const generator = makeGenerator({
      model: "openai/gpt-image-2.5-flare",
      fetch: fetchImpl,
    });

    const images = await generator.generate({ prompt: "fallback url download", tier: 0 });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe("https://cdn.openrouter.ai/generated/out.jpg");
    expect(images[0]).toEqual({
      mime: "image/jpeg",
      base64: Buffer.from([1, 2, 3, 4]).toString("base64"),
      meta: { cost: 0.013, usage: { cost: 0.013 } },
    });
  });

  it("支持 HttpClient 传输并在未注入任何传输层时直接拒绝", async () => {
    const { calls, http } = fakeHttpClient(async () => ({
      status: 200,
      body: JSON.stringify({
        data: [{ b64_json: Buffer.from("via-http").toString("base64"), media_type: "image/png" }],
      }),
    }));

    const viaHttp = makeGenerator({ http });
    const images = await viaHttp.generate({ prompt: "look", tier: 1 });
    expect(calls).toHaveLength(1);
    expect(images[0]?.mime).toBe("image/png");

    const unconfigured = makeGenerator();
    await expect(unconfigured.generate({ prompt: "look", tier: 1 })).rejects.toMatchObject({
      code: "transport_error",
      retryable: false,
    });
  });

  it("对 402 余额不足、429 限流、401 鉴权与 5xx 错误分类并严格脱敏密钥与 base64", async () => {
    const paymentFetch = fakeFetch(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                "Insufficient credits for Bearer sk-or-secret-test-key payload data:image/png;base64,AAAA",
            },
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
    );
    const paymentGen = makeGenerator({ fetch: paymentFetch.fetchImpl });
    await expect(paymentGen.generate({ prompt: "x", tier: 1 })).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(OpenRouterImageError);
        const oe = err as OpenRouterImageError;
        expect(oe.code).toBe("insufficient_credits");
        expect(oe.status).toBe(402);
        expect(oe.retryable).toBe(false);
        expect(oe.message).not.toContain("sk-or-secret-test-key");
        expect(oe.message).not.toContain("AAAA");
        expect(oe.message).toBe("openrouter_image_error:insufficient_credits:402");
        return true;
      },
    );

    const rateFetch = fakeFetch(
      async () =>
        new Response(
          JSON.stringify({ error: { message: "rate limited for sk-or-secret-test-key" } }),
          { status: 429 },
        ),
    );
    const rateGen = makeGenerator({ fetch: rateFetch.fetchImpl });
    await expect(rateGen.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "rate_limit",
      status: 429,
      retryable: true,
    });

    const authFetch = fakeFetch(
      async () =>
        new Response(JSON.stringify({ error: { message: "unauthorized" } }), { status: 401 }),
    );
    const authGen = makeGenerator({ fetch: authFetch.fetchImpl });
    await expect(authGen.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "auth_error",
      status: 401,
      retryable: false,
    });

    const serverFetch = fakeFetch(
      async () =>
        new Response(JSON.stringify({ error: { message: "upstream 502" } }), { status: 502 }),
    );
    const serverGen = makeGenerator({ fetch: serverFetch.fetchImpl });
    await expect(serverGen.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "server_error",
      status: 502,
      retryable: true,
    });
  });

  it("接入 AssetStore 落盘与 JobStore 状态流转并保留 usage.cost 元数据", async () => {
    const assets = memoryAssetStore();
    const jobs = memoryJobStore();
    const { fetchImpl } = fakeFetch(
      async () =>
        new Response(
          JSON.stringify({
            data: [{ b64_json: Buffer.from("job-img-bytes").toString("base64") }],
            usage: { cost: 0.025 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const generator = makeGenerator({ assets, jobs, fetch: fetchImpl });
    const jobRef = await generator.submit({ prompt: "async job", tier: 1 });
    expect(jobRef.adapterId).toBe("openrouter-image");

    let polled = await generator.poll(jobRef);
    for (let i = 0; i < 20 && polled.status === "pending"; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
      polled = await generator.poll(jobRef);
    }

    expect(polled.status).toBe("succeeded");
    if (polled.status === "succeeded") {
      expect(polled.images).toHaveLength(1);
      expect(polled.images[0]?.uri).toBe("/api/assets/asset-1");
      expect(polled.meta).toEqual({ cost: 0.025, usage: { cost: 0.025 } });
    }
    expect(jobs.transitions.map((t) => t.status)).toEqual(["pending", "running", "succeeded"]);
    expect(assets.items.size).toBe(1);
  });
});
