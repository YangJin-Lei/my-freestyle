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
  createGeminiImageGenerator,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_IMAGE_MODEL,
  GeminiImageError,
  type GeminiImageGeneratorOptions,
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
      const record: JobRecord = {
        id: `job-${++seq}`,
        kind,
        status: "pending",
        payload,
        attempts: 0,
        createdAt: now(),
        updatedAt: now(),
      };
      records.set(record.id, record);
      transitions.push({ id: record.id, status: "pending" });
      return record;
    },
    async update(id, patch: JobUpdate) {
      const existing = records.get(id);
      if (!existing) {
        return;
      }
      transitions.push({ id, status: patch.status });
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

function baseOptions(
  overrides: Partial<GeminiImageGeneratorOptions> = {},
): GeminiImageGeneratorOptions {
  return {
    apiKey: "gemini-secret-key",
    ...overrides,
  };
}

describe("createGeminiImageGenerator", () => {
  it("跳过 thought 图，保留带签名的正式图，只有 thought 时返回可诊断错误", async () => {
    const thought = { thought: true, inlineData: { mimeType: "image/png", data: "AAAA" } };
    const final = {
      thoughtSignature: "opaque",
      inlineData: { mimeType: "image/png", data: "AQID" },
    };
    for (const parts of [[thought, final], [thought]]) {
      const generator = createGeminiImageGenerator({
        apiKey: "placeholder",
        model: "gemini-nano-banana-3",
        fetch: async () => Response.json({ candidates: [{ content: { parts } }] }),
      });
      const pending = generator.generate({ prompt: "preview", tier: 1 });
      if (parts.length === 2) {
        expect(await pending).toEqual([{ mime: "image/png", base64: "AQID" }]);
      } else {
        await expect(pending).rejects.toMatchObject({
          code: "empty_response",
          detail: "only_thought_images",
          retryable: true,
        });
      }
    }
  });

  it("支持默认与可覆盖模型名，通过 generateContent 生成单图", async () => {
    const outputBase64 = Buffer.from("generated-png-bytes").toString("base64");
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                { text: "ok" },
                { inlineData: { mimeType: "image/png", data: outputBase64 } },
              ],
            },
            finishReason: "STOP",
          },
        ],
      }),
    );

    const defaultGen = createGeminiImageGenerator(baseOptions({ fetch: fetchImpl }));
    expect(defaultGen.model).toBe(DEFAULT_GEMINI_IMAGE_MODEL);

    const customGen = createGeminiImageGenerator(
      baseOptions({
        model: "gemini-3.1-flash-image-preview",
        fetch: fetchImpl,
      }),
    );
    expect(customGen.model).toBe("gemini-3.1-flash-image-preview");

    const images = await customGen.generate({
      prompt: "studio fashion portrait",
      tier: 1,
    });

    expect(calls[0]?.url).toBe(
      `${DEFAULT_GEMINI_BASE_URL}/models/gemini-3.1-flash-image-preview:generateContent`,
    );
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("gemini-secret-key");
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
      generationConfig: { responseModalities: string[] };
    };
    expect(body.contents[0]?.parts).toEqual([{ text: "studio fashion portrait" }]);
    expect(body.generationConfig.responseModalities).toEqual(["TEXT", "IMAGE"]);
    expect(images).toEqual([{ mime: "image/png", base64: outputBase64 }]);
  });

  it("支持通过注入的 HttpClient 发起请求，未注入传输层时拒绝绕过审计", async () => {
    const outB64 = Buffer.from("via-http-client").toString("base64");
    const { calls, http } = fakeHttpClient(() => ({
      status: 200,
      body: JSON.stringify({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/webp", data: outB64 } }] } },
        ],
      }),
    }));

    const viaHttp = createGeminiImageGenerator(baseOptions({ http }));
    const images = await viaHttp.generate({ prompt: "look", tier: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("POST");
    expect(images).toEqual([{ mime: "image/webp", base64: outB64 }]);

    const unconfigured = createGeminiImageGenerator(baseOptions());
    await expect(unconfigured.generate({ prompt: "look", tier: 1 })).rejects.toMatchObject({
      code: "transport_error",
      detail: "http_client_or_audited_fetch_required",
    });
  });

  it("多参考图试穿编辑：依次编码人物图、衣物图与合成底图 inlineData", async () => {
    const personB64 = Buffer.from("person-photo").toString("base64");
    const garmentB64 = Buffer.from("garment-photo").toString("base64");
    const compositeB64 = Buffer.from("composite-canvas").toString("base64");
    const resultB64 = Buffer.from("tryon-result").toString("base64");

    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: resultB64 } }] } },
        ],
      }),
    );

    const generator = createGeminiImageGenerator(baseOptions({ fetch: fetchImpl }));
    const images = await generator.generate({
      prompt: "Dress the subject in the target coat while preserving pose",
      references: [
        { id: "person", kind: "user_photo", uri: `data:image/jpeg;base64,${personB64}` },
        { id: "garment", kind: "product", uri: `data:image/webp;base64,${garmentB64}` },
        { id: "composite", kind: "reference", uri: `data:image/png;base64,${compositeB64}` },
      ],
      tier: 2,
    });

    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      contents: Array<{
        parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
      }>;
    };
    expect(body.contents[0]?.parts).toEqual([
      { text: "Dress the subject in the target coat while preserving pose" },
      { inlineData: { mimeType: "image/jpeg", data: personB64 } },
      { inlineData: { mimeType: "image/webp", data: garmentB64 } },
      { inlineData: { mimeType: "image/png", data: compositeB64 } },
    ]);
    expect(images).toEqual([{ mime: "image/jpeg", base64: resultB64 }]);
  });

  it("支持 9:16、3:4、1:1 画幅比例透传与像素宽高自动映射", async () => {
    const outB64 = Buffer.from("img").toString("base64");
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: outB64 } }] } },
        ],
      }),
    );

    const generator = createGeminiImageGenerator(
      baseOptions({ fetch: fetchImpl, aspectRatio: "1:1" }),
    );

    await generator.generate({
      prompt: "p1",
      params: { extra: { aspectRatio: "9:16", imageSize: "2K" } },
      tier: 1,
    });
    await generator.generate({
      prompt: "p2",
      params: { width: 768, height: 1024 },
      tier: 1,
    });
    await generator.generate({
      prompt: "p3",
      tier: 1,
    });

    const body1 = JSON.parse(String(calls[0]?.init?.body)) as {
      generationConfig: { imageConfig?: { aspectRatio?: string; imageSize?: string } };
    };
    const body2 = JSON.parse(String(calls[1]?.init?.body)) as {
      generationConfig: { imageConfig?: { aspectRatio?: string } };
    };
    const body3 = JSON.parse(String(calls[2]?.init?.body)) as {
      generationConfig: { imageConfig?: { aspectRatio?: string } };
    };

    expect(body1.generationConfig.imageConfig).toEqual({ aspectRatio: "9:16", imageSize: "2K" });
    expect(body2.generationConfig.imageConfig).toEqual({ aspectRatio: "3:4" });
    expect(body3.generationConfig.imageConfig).toEqual({ aspectRatio: "1:1" });
  });

  it("对 429 / 5xx / SAFETY / RECITATION 返回结构化错误且脱敏秘钥与图像载荷", async () => {
    const rateLimitFetch = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: "quota exceeded for key gemini-secret-key with data:image/png;base64,AAAA",
            },
          }),
          { status: 429 },
        ),
    ).fetchImpl;
    const rateGen = createGeminiImageGenerator(baseOptions({ fetch: rateLimitFetch }));
    await expect(rateGen.generate({ prompt: "x", tier: 1 })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(GeminiImageError);
      const ge = err as GeminiImageError;
      expect(ge.code).toBe("rate_limit");
      expect(ge.status).toBe(429);
      expect(ge.retryable).toBe(true);
      expect(ge.message).not.toContain("gemini-secret-key");
      expect(ge.message).not.toContain("AAAA");
      return true;
    });

    const serverErrFetch = fakeFetch(
      () =>
        new Response(JSON.stringify({ error: { message: "backend unavailable" } }), {
          status: 503,
        }),
    ).fetchImpl;
    const serverGen = createGeminiImageGenerator(baseOptions({ fetch: serverErrFetch }));
    await expect(serverGen.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "server_error",
      status: 503,
      retryable: true,
    });

    const safetyFetch = fakeFetch(() =>
      Response.json({
        promptFeedback: { blockReason: "SAFETY", blockReasonMessage: "policy triggered" },
      }),
    ).fetchImpl;
    const safetyGen = createGeminiImageGenerator(baseOptions({ fetch: safetyFetch }));
    await expect(safetyGen.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "safety_blocked",
      blockReason: "SAFETY",
      retryable: false,
    });

    const recitationFetch = fakeFetch(() =>
      Response.json({
        candidates: [{ finishReason: "RECITATION", content: { parts: [] } }],
      }),
    ).fetchImpl;
    const recitationGen = createGeminiImageGenerator(baseOptions({ fetch: recitationFetch }));
    await expect(recitationGen.generate({ prompt: "x", tier: 1 })).rejects.toMatchObject({
      code: "recitation_blocked",
      finishReason: "RECITATION",
      retryable: false,
    });
  });

  it("接入 AssetStore 落盘与 JobStore 状态流转（running -> succeeded / failed）", async () => {
    const rawBytes = Uint8Array.from([137, 80, 78, 71, 10, 20, 30]);
    const expectedSha = createHash("sha256").update(rawBytes).digest("hex");
    const outB64 = Buffer.from(rawBytes).toString("base64");

    const assets = memoryAssetStore();
    const jobs = memoryJobStore();
    const { fetchImpl } = fakeFetch(() =>
      Response.json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: outB64 } }] } },
        ],
      }),
    );

    const generator = createGeminiImageGenerator(baseOptions({ fetch: fetchImpl, assets, jobs }));
    const jobRef = await generator.submit({
      prompt: "try on outfit",
      references: [{ id: "u1", kind: "user_photo", uri: "data:image/png;base64,AQID" }],
      tier: 1,
    });

    let polled = await generator.poll(jobRef);
    for (let i = 0; i < 50 && polled.status === "pending"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      polled = await generator.poll(jobRef);
    }

    expect(polled.status).toBe("succeeded");
    if (polled.status === "succeeded") {
      expect(polled.images).toEqual([
        { id: "asset-1", kind: "reference", uri: "/api/assets/asset-1" },
      ]);
    }
    const storedAsset = await assets.get("asset-1");
    expect(storedAsset?.info.sha256).toBe(expectedSha);
    expect(new Uint8Array(storedAsset?.bytes ?? [])).toEqual(rawBytes);

    expect(jobs.transitions.map((t) => t.status)).toEqual(["pending", "running", "succeeded"]);
    const jobRecord = jobs.records.get(jobRef.id);
    expect(JSON.stringify(jobRecord?.payload)).not.toContain("AQID");
    expect(JSON.stringify(jobRecord)).not.toContain("gemini-secret-key");

    // 失败路径流转验证
    const failJobs = memoryJobStore();
    const failFetch = fakeFetch(() => new Response("rate limit", { status: 429 })).fetchImpl;
    const failGen = createGeminiImageGenerator(
      baseOptions({ fetch: failFetch, assets, jobs: failJobs }),
    );
    const failRef = await failGen.submit({ prompt: "fail-case", tier: 1 });
    let failResult = await failGen.poll(failRef);
    for (let i = 0; i < 50 && failResult.status === "pending"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      failResult = await failGen.poll(failRef);
    }
    expect(failResult.status).toBe("failed");
    if (failResult.status === "failed") {
      expect(failResult.error).toContain("gemini_image_error:rate_limit:429");
    }
    expect(failJobs.transitions.map((t) => t.status)).toEqual(["pending", "running", "failed"]);
  });
});
