import { createHash } from "node:crypto";
import {
  type AssetInfo,
  type AssetStore,
  type HttpClient,
  type HttpRequest,
  z,
} from "@freestyle/core";
import { describe, expect, it } from "vitest";
import {
  createOpenAILLMProvider,
  DEFAULT_OPENAI_LLM_BASE_URL,
  DEFAULT_OPENAI_LLM_MODEL,
  extractJsonText,
  type LLMUsageMetrics,
  OpenAILLMError,
  type OpenAILLMProviderOptions,
  parseStructuredJson,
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

function memoryAssetStore(): AssetStore & {
  seed: (id: string, bytes: Uint8Array, mime: string) => void;
} {
  const items = new Map<string, { info: AssetInfo; bytes: Uint8Array }>();
  return {
    seed(id, bytes, mime) {
      items.set(id, {
        info: {
          id,
          mime,
          bytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          createdAt: new Date().toISOString(),
          url: `/api/assets/${id}`,
        },
        bytes,
      });
    },
    async put(bytes, mime) {
      const id = `asset-${items.size + 1}`;
      const info: AssetInfo = {
        id,
        mime,
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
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

function baseOptions(overrides: Partial<OpenAILLMProviderOptions> = {}): OpenAILLMProviderOptions {
  return {
    baseURL: DEFAULT_OPENAI_LLM_BASE_URL,
    apiKey: "sk-llm-secret-123",
    ...overrides,
  };
}

describe("createOpenAILLMProvider", () => {
  it("支持文本补全、默认与可覆盖模型名及 HttpClient/Fetch 注入校验", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({
        choices: [{ message: { content: "建议选 M 码，肩宽与胸围合适。" } }],
      }),
    );

    const provider = createOpenAILLMProvider(
      baseOptions({
        baseURL: "https://api.deepseek.com/v1/",
        model: "deepseek-chat",
        fetch: fetchImpl,
      }),
    );
    expect(provider.model).toBe("deepseek-chat");

    const defaultProvider = createOpenAILLMProvider(baseOptions({ fetch: fetchImpl }));
    expect(defaultProvider.model).toBe(DEFAULT_OPENAI_LLM_MODEL);

    const answer = await provider.complete(
      [
        { role: "system", content: "fit advisor" },
        { role: "user", content: "how does M fit?" },
      ],
      { temperature: 0.2 },
    );

    expect(answer).toBe("建议选 M 码，肩宽与胸围合适。");
    expect(calls[0]?.url).toBe("https://api.deepseek.com/v1/chat/completions");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-llm-secret-123");
    const payload = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(payload.model).toBe("deepseek-chat");
    expect(payload.temperature).toBe(0.2);

    const { calls: httpCalls, http } = fakeHttpClient(() => ({
      status: 200,
      body: JSON.stringify({ choices: [{ message: { content: "via http client" } }] }),
    }));
    const viaHttp = createOpenAILLMProvider(baseOptions({ http }));
    expect(await viaHttp.complete([{ role: "user", content: "hi" }])).toBe("via http client");
    expect(httpCalls).toHaveLength(1);

    const missingTransport = createOpenAILLMProvider(baseOptions());
    await expect(
      missingTransport.complete([{ role: "user", content: "hi" }]),
    ).rejects.toMatchObject({
      code: "transport_error",
      detail: "http_client_or_audited_fetch_required",
    });
  });

  it("支持多模态图像输入（AssetStore / 二进制 / DataURL 组装 image_url）", async () => {
    const assets = memoryAssetStore();
    const assetBytes = Uint8Array.from([1, 2, 3, 4]);
    assets.seed("size-shot", assetBytes, "image/png");

    const { calls, fetchImpl } = fakeFetch(() =>
      Response.json({ choices: [{ message: { content: '{"chestCm":110}' } }] }),
    );
    const provider = createOpenAILLMProvider(
      baseOptions({ fetch: fetchImpl, assets, model: "gpt-4o-mini" }),
    );

    await provider.complete([{ role: "user", content: "提取尺码表" }], {
      responseFormat: "json_object",
      images: [
        { kind: "asset", assetId: "size-shot", detail: "high" },
        { kind: "bytes", bytes: Uint8Array.from([5, 6]), mime: "image/jpeg" },
        "data:image/webp;base64,AAAA",
      ],
    });

    const payload = JSON.parse(String(calls[0]?.init?.body)) as {
      response_format?: { type: string };
      messages: Array<{
        role: string;
        content: Array<{
          type: string;
          text?: string;
          image_url?: { url: string; detail?: string };
        }>;
      }>;
    };
    expect(payload.response_format).toEqual({ type: "json_object" });
    const parts = payload.messages[0]?.content ?? [];
    expect(parts).toHaveLength(4);
    expect(parts[0]).toEqual({ type: "text", text: "提取尺码表" });
    expect(parts[1]).toEqual({
      type: "image_url",
      image_url: {
        url: `data:image/png;base64,${Buffer.from(assetBytes).toString("base64")}`,
        detail: "high",
      },
    });
    expect(parts[2]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${Buffer.from([5, 6]).toString("base64")}` },
    });
    expect(parts[3]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/webp;base64,AAAA" },
    });

    const multi = await provider.completeMultimodal([
      {
        role: "user",
        content: [
          { type: "text", text: "看图" },
          { type: "image", image: { kind: "asset", assetId: "size-shot" } },
        ],
      },
    ]);
    expect(multi).toBe('{"chestCm":110}');
  });

  it("支持结构化 JSON 输出提取（剥离 markdown json fence）与 Zod 校验", async () => {
    const wrapped =
      '好的，解析结果如下：\n```json\n{"title":"纯棉衬衫","chestCm":112}\n```\n供参考。';
    expect(extractJsonText(wrapped)).toBe('{"title":"纯棉衬衫","chestCm":112}');

    const ItemSchema = z.object({ title: z.string(), chestCm: z.number().positive() });
    expect(parseStructuredJson(wrapped, ItemSchema)).toEqual({ title: "纯棉衬衫", chestCm: 112 });

    const { fetchImpl } = fakeFetch(() =>
      Response.json({ choices: [{ message: { content: wrapped } }] }),
    );
    const provider = createOpenAILLMProvider(baseOptions({ fetch: fetchImpl }));
    const result = await provider.completeJson([{ role: "user", content: "extract" }], ItemSchema);
    expect(result).toEqual({ title: "纯棉衬衫", chestCm: 112 });

    const { fetchImpl: badSchemaFetch } = fakeFetch(() =>
      Response.json({ choices: [{ message: { content: '{"title":"x","chestCm":-5}' } }] }),
    );
    const badProvider = createOpenAILLMProvider(baseOptions({ fetch: badSchemaFetch }));
    await expect(
      badProvider.completeJson([{ role: "user", content: "extract" }], ItemSchema),
    ).rejects.toMatchObject({ code: "schema_validation_failed" });
  });

  it("对 429 / 5xx 返回结构化错误并严格脱敏 API Key 与图片 base64", async () => {
    const { fetchImpl: f429 } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                "Rate limit for Bearer sk-llm-secret-123 with payload data:image/png;base64,SECRETBASE64",
            },
          }),
          { status: 429 },
        ),
    );
    const p429 = createOpenAILLMProvider(baseOptions({ fetch: f429 }));
    await expect(p429.complete([{ role: "user", content: "hi" }])).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(OpenAILLMError);
        const e = err as OpenAILLMError;
        expect(e.code).toBe("rate_limit");
        expect(e.status).toBe(429);
        expect(e.retryable).toBe(true);
        expect(e.message).not.toContain("sk-llm-secret-123");
        expect(e.message).not.toContain("SECRETBASE64");
        expect(e.message).toContain("[REDACTED]");
        expect(e.message).toContain("[IMAGE_DATA]");
        return true;
      },
    );

    const { fetchImpl: f503 } = fakeFetch(
      () => new Response(JSON.stringify({ error: { message: "upstream down" } }), { status: 503 }),
    );
    const p503 = createOpenAILLMProvider(baseOptions({ fetch: f503 }));
    await expect(p503.complete([{ role: "user", content: "hi" }])).rejects.toMatchObject({
      code: "server_error",
      status: 503,
      retryable: true,
    });
  });

  it("解析 OpenAI/Gemini 与 DeepSeek 缓存用量遥测，并按需安全透传 prompt_cache_key", async () => {
    // 1) OpenAI / Gemini: usage.prompt_tokens_details.cached_tokens
    const { calls: oaCalls, fetchImpl: oaFetch } = fakeFetch(() =>
      Response.json({
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 120,
          total_tokens: 1120,
          prompt_tokens_details: { cached_tokens: 800 },
        },
      }),
    );
    const oaProvider = createOpenAILLMProvider(baseOptions({ fetch: oaFetch }));
    const receivedUsages: LLMUsageMetrics[] = [];

    const jsonRes = await oaProvider.completeJsonWithUsage(
      [{ role: "user", content: "test" }],
      z.object({ ok: z.boolean() }),
      {
        promptCacheKey: "freestyle:fit:abc123",
        onUsage: (u) => receivedUsages.push(u),
      },
    );

    expect(jsonRes.data).toEqual({ ok: true });
    expect(jsonRes.usage).toEqual({
      promptTokens: 1000,
      completionTokens: 120,
      totalTokens: 1120,
      cachedPromptTokens: 800,
      uncachedPromptTokens: 200,
      cacheHitRate: 0.8,
    });
    expect(oaProvider.lastUsage).toEqual(jsonRes.usage);
    expect(receivedUsages).toEqual([jsonRes.usage]);

    const oaBody = JSON.parse(String(oaCalls[0]?.init?.body)) as Record<string, unknown>;
    expect(oaBody.prompt_cache_key).toBe("freestyle:fit:abc123");

    // 2) DeepSeek: usage.prompt_cache_hit_tokens & prompt_cache_miss_tokens，未传 promptCacheKey 时不污染请求体
    const { calls: dsCalls, fetchImpl: dsFetch } = fakeFetch(() =>
      Response.json({
        choices: [{ message: { content: "ok" } }],
        usage: {
          prompt_tokens: 500,
          completion_tokens: 50,
          total_tokens: 550,
          prompt_cache_hit_tokens: 350,
          prompt_cache_miss_tokens: 150,
        },
      }),
    );
    const dsProvider = createOpenAILLMProvider(
      baseOptions({ baseURL: "https://api.deepseek.com/v1", fetch: dsFetch }),
    );
    const dsRes = await dsProvider.completeWithUsage([{ role: "user", content: "hi" }]);

    expect(dsRes.text).toBe("ok");
    expect(dsRes.usage).toEqual({
      promptTokens: 500,
      completionTokens: 50,
      totalTokens: 550,
      cachedPromptTokens: 350,
      uncachedPromptTokens: 150,
      cacheHitRate: 0.7,
    });
    const dsBody = JSON.parse(String(dsCalls[0]?.init?.body)) as Record<string, unknown>;
    expect("prompt_cache_key" in dsBody).toBe(false);

    // 3) enablePromptCacheKey === false 时，即使传入 promptCacheKey 也不写入请求体
    const { calls: disabledCalls, fetchImpl: disabledFetch } = fakeFetch(() =>
      Response.json({ choices: [{ message: { content: "ok" } }] }),
    );
    const compatProvider = createOpenAILLMProvider(
      baseOptions({ fetch: disabledFetch, enablePromptCacheKey: false }),
    );
    await compatProvider.complete([{ role: "user", content: "hi" }], {
      promptCacheKey: "should-not-appear",
    });
    const disabledBody = JSON.parse(String(disabledCalls[0]?.init?.body)) as Record<
      string,
      unknown
    >;
    expect("prompt_cache_key" in disabledBody).toBe(false);
  });
});
