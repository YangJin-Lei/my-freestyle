import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LLMProvider } from "@freestyle/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  Config,
  createDynamicLLMProxy,
  createProviderRuntime,
  createProviderStore,
  loadConfig,
  type ResolvedProvider,
  type SaveProviderInput,
} from "../src/index";

const tempDirs: string[] = [];

async function setup(env: Record<string, string | undefined> = {}) {
  const homeDir = await mkdtemp(join(tmpdir(), "freestyle-providers-"));
  tempDirs.push(homeDir);
  const config = Config.parse({
    image: {
      default: "openai",
      providers: {
        openai: {
          baseURL: "https://api.openai.com/v1",
          model: "gpt-image-1",
          apiKeyEnv: "OPENAI_API_KEY",
        },
      },
    },
  });
  return { homeDir, store: createProviderStore({ homeDir, config, env }) };
}

function imageInput(overrides: Partial<SaveProviderInput> = {}): SaveProviderInput {
  return {
    id: "doubao",
    kind: "image",
    label: "字节豆包 Seedream",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seedream-4-0",
    apiKey: "ark-secret-key",
    ...overrides,
  };
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("ProviderStore", () => {
  it("保存后写入本地 secrets.json，列表只返回掩码", async () => {
    const { homeDir, store } = await setup();
    const providers = await store.save(imageInput());

    const saved = providers.find((provider) => provider.id === "doubao");
    expect(saved?.configured).toBe(true);
    expect(saved?.keySource).toBe("settings");
    expect(saved?.keyMasked).toContain("•");
    expect(saved?.keyMasked).not.toContain("ark-secret-key");
    expect(JSON.stringify(providers)).not.toContain("ark-secret-key");

    const raw = await readFile(join(homeDir, "secrets.json"), "utf8");
    expect(raw).toContain("ark-secret-key");
    expect(store.secretsPath).toBe(join(homeDir, "secrets.json"));
  });

  it("设置密钥优先于环境变量，默认服务从设置读取", async () => {
    const { store } = await setup({ OPENAI_API_KEY: "env-key" });

    const before = store.resolveImage();
    expect(before?.id).toBe("openai");
    expect(before?.apiKey).toBe("env-key");

    await store.save(imageInput({ makeDefault: true }));
    const after = store.resolveImage();
    expect(after?.id).toBe("doubao");
    expect(after?.apiKey).toBe("ark-secret-key");

    const openai = store.list().find((provider) => provider.id === "openai");
    expect(openai?.source).toBe("config");
    expect(openai?.keySource).toBe("env");
  });

  it("文本未单独配置时可复用开启共享的生图服务", async () => {
    const { store } = await setup();
    expect(store.resolveText()).toBeUndefined();

    await store.save(imageInput({ sharedText: true }));
    const text = store.resolveText();
    expect(text?.id).toBe("doubao");
    expect(text?.kind).toBe("image");
  });

  it("删除设置后回退到环境变量配置", async () => {
    const { store } = await setup({ OPENAI_API_KEY: "env-key" });
    await store.save(imageInput({ makeDefault: true }));

    const providers = await store.remove("doubao");
    expect(providers.some((provider) => provider.id === "doubao")).toBe(false);
    expect(store.resolveImage()?.id).toBe("openai");
  });

  it("测试连接读取模型列表并识别鉴权失败", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-providers-"));
    tempDirs.push(homeDir);
    const config = Config.parse({});
    const okStore = createProviderStore({
      homeDir,
      config,
      env: {},
      fetch: (async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: [{ id: "model-a" }] }),
      })) as unknown as typeof fetch,
    });
    await okStore.save(imageInput());
    const ok = await okStore.test("doubao");
    expect(ok.ok).toBe(true);
    expect(ok.models).toEqual(["model-a"]);

    const failStore = createProviderStore({
      homeDir,
      config,
      env: {},
      fetch: (async () => ({
        ok: false,
        status: 401,
        text: async () => "invalid api key",
      })) as unknown as typeof fetch,
    });
    const fail = await failStore.test("doubao");
    expect(fail.ok).toBe(false);
    expect(fail.message).toContain("密钥无效");
  });

  it("Cloudflare 服务按 Account ID 生成地址并校验 Token", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-providers-"));
    tempDirs.push(homeDir);
    const calls: string[] = [];
    const store = createProviderStore({
      homeDir,
      config: Config.parse({}),
      env: {},
      fetch: (async (input: string | URL | Request) => {
        calls.push(typeof input === "string" ? input : String(input));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ result: { status: "active" }, success: true }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
    });

    const providers = await store.save({
      id: "cloudflare",
      kind: "image",
      label: "Cloudflare Workers AI（免费档）",
      model: "@cf/black-forest-labs/flux-1-schnell",
      apiKey: "cf-token",
      flavor: "cloudflare",
      accountId: "acc-123",
    });
    const view = providers.find((provider) => provider.id === "cloudflare");
    expect(view?.flavor).toBe("cloudflare");
    expect(view?.accountId).toBe("acc-123");
    expect(view?.baseURL).toBe("https://api.cloudflare.com/client/v4/accounts/acc-123/ai");
    expect(view?.keyMasked).not.toContain("cf-token");

    const textProviders = await store.save({
      id: "cloudflare-text",
      kind: "text",
      label: "Cloudflare Text",
      model: "@cf/meta/llama-3.1-8b-instruct",
      apiKey: "cf-token",
      flavor: "cloudflare",
      accountId: "acc-123",
    });
    expect(textProviders.find((provider) => provider.id === "cloudflare-text")?.baseURL).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc-123/ai/v1",
    );

    const result = await store.test("cloudflare");
    expect(result.ok).toBe(true);
    expect(result.message).toContain("Cloudflare");
    expect(calls[0]).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc-123/ai/models/search?per_page=1",
    );
  });

  it("Gemini flavor 默认原生端点、透传 aspectRatio/quality 并使用 x-goog-api-key 测试连接", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-providers-"));
    tempDirs.push(homeDir);
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    const store = createProviderStore({
      homeDir,
      config: Config.parse({}),
      env: {},
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        seenHeaders.push(init?.headers as Record<string, string> | undefined);
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              models: [
                { name: "models/gemini-2.5-flash-image" },
                { name: "models/gemini-3.1-flash-image-preview" },
              ],
            }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
    });

    const providers = await store.save({
      id: "google",
      kind: "image",
      label: "Google Gemini（Nano Banana）",
      model: "gemini-2.5-flash-image",
      flavor: "gemini",
      apiKey: "gemini-secret-key",
      aspectRatio: "3:4",
      makeDefault: true,
    });
    const view = providers.find((provider) => provider.id === "google");
    expect(view?.flavor).toBe("gemini");
    expect(view?.baseURL).toBe("https://generativelanguage.googleapis.com/v1beta");
    expect(view?.aspectRatio).toBe("3:4");
    expect(view?.apiKeyEnv).toBe("GEMINI_API_KEY");

    const resolved = store.resolveImage();
    expect(resolved?.flavor).toBe("gemini");
    expect(resolved?.aspectRatio).toBe("3:4");

    const result = await store.test("google");
    expect(result.ok).toBe(true);
    expect(result.models).toEqual(["gemini-2.5-flash-image", "gemini-3.1-flash-image-preview"]);
    expect((seenHeaders[0] as Record<string, string>)["x-goog-api-key"]).toBe("gemini-secret-key");

    const openaiViews = await store.save({
      id: "openai-custom",
      kind: "image",
      label: "OpenAI",
      baseURL: "https://api.openai.com/v1",
      model: "gpt-image-1",
      flavor: "openai",
      size: "1024x1536",
      quality: "high",
      apiKey: "oa-key",
    });
    const oaView = openaiViews.find((provider) => provider.id === "openai-custom");
    expect(oaView?.size).toBe("1024x1536");
    expect(oaView?.quality).toBe("high");
  });
});

describe("ProviderRuntime", () => {
  it("保存新密钥后自动重建生图实例", async () => {
    const { store } = await setup();
    const ids: string[] = [];
    const runtime = createProviderRuntime({
      store,
      createImageGenerator: (provider: ResolvedProvider) => {
        ids.push(provider.apiKey);
        return { id: provider.id } as never;
      },
    });

    expect(runtime.image()).toBeUndefined();
    await store.save(imageInput());
    expect(runtime.image()?.id).toBe("doubao");
    expect(runtime.image()?.id).toBe("doubao");
    expect(ids).toEqual(["ark-secret-key"]);

    await store.save(imageInput({ apiKey: "new-key" }));
    runtime.image();
    expect(ids).toEqual(["ark-secret-key", "new-key"]);
  });

  it("aspectRatio 或 quality 变更后重建生图实例", async () => {
    const { store } = await setup();
    const seen: Array<{ flavor: string; aspectRatio?: string; quality?: string }> = [];
    const runtime = createProviderRuntime({
      store,
      createImageGenerator: (provider: ResolvedProvider) => {
        seen.push({
          flavor: provider.flavor,
          aspectRatio: provider.aspectRatio,
          quality: provider.quality,
        });
        return { id: provider.id } as never;
      },
    });

    await store.save({
      id: "google",
      kind: "image",
      label: "Google Gemini",
      model: "gemini-2.5-flash-image",
      flavor: "gemini",
      aspectRatio: "3:4",
      apiKey: "gem-key",
      makeDefault: true,
    });
    runtime.image();
    await store.save({
      id: "google",
      kind: "image",
      label: "Google Gemini",
      model: "gemini-2.5-flash-image",
      flavor: "gemini",
      aspectRatio: "9:16",
      apiKey: "gem-key",
    });
    runtime.image();
    expect(seen).toEqual([
      { flavor: "gemini", aspectRatio: "3:4", quality: undefined },
      { flavor: "gemini", aspectRatio: "9:16", quality: undefined },
    ]);
  });

  it("文本 LLM 保存或切换配置后免重启热更新并经代理透传最新实例", async () => {
    const { store } = await setup();
    const seenModels: string[] = [];
    const runtime = createProviderRuntime({
      store,
      createImageGenerator: (provider: ResolvedProvider) => ({ id: provider.id }) as never,
      createLLMProvider: (provider: ResolvedProvider): LLMProvider => ({
        id: provider.id,
        dataLeavesDevice: true,
        complete: async () => {
          seenModels.push(`${provider.id}:${provider.model}:${provider.apiKey}`);
          return provider.model;
        },
      }),
    });

    expect(runtime.llm()).toBeUndefined();
    expect(runtime.text()).toBeUndefined();

    const proxy = createDynamicLLMProxy(runtime);
    await expect(proxy.complete([{ role: "user", content: "hi" }])).rejects.toThrow(
      /llm_provider_unconfigured/,
    );

    await store.save({
      id: "openai-text",
      kind: "text",
      label: "OpenAI",
      baseURL: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      apiKey: "oa-text-1",
      makeDefault: true,
    });
    expect(await proxy.complete([{ role: "user", content: "hi" }])).toBe("gpt-4.1-mini");

    await store.save({
      id: "deepseek",
      kind: "text",
      label: "DeepSeek",
      baseURL: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "ds-key-2",
      makeDefault: true,
    });
    expect(await proxy.complete([{ role: "user", content: "hi" }])).toBe("deepseek-chat");
    expect(seenModels).toEqual([
      "openai-text:gpt-4.1-mini:oa-text-1",
      "deepseek:deepseek-chat:ds-key-2",
    ]);
  });

  it("createDynamicLLMProxy 完整透传 options（含 promptCacheKey / enablePromptCacheKey / onUsage）", async () => {
    const { homeDir, store } = await setup();
    const loadedConfig = loadConfig({ homeDir });
    const seenOptions: unknown[] = [];

    const runtime = createProviderRuntime({
      store,
      createImageGenerator: (provider: ResolvedProvider) => ({ id: provider.id }) as never,
      createLLMProvider: (provider: ResolvedProvider): LLMProvider => ({
        id: provider.id,
        dataLeavesDevice: true,
        complete: async (_messages, callOptions) => {
          seenOptions.push(callOptions);
          const cb = (callOptions as { onUsage?: (usage: unknown) => void } | undefined)?.onUsage;
          cb?.({
            promptTokens: 1000,
            completionTokens: 120,
            totalTokens: 1120,
            cachedPromptTokens: 800,
            uncachedPromptTokens: 200,
            cacheHitRate: 0.8,
          });
          return "ok";
        },
      }),
    });

    await store.save({
      id: "openai-text",
      kind: "text",
      label: "OpenAI",
      baseURL: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      apiKey: "oa-text-1",
      makeDefault: true,
    });

    const proxy = createDynamicLLMProxy(runtime);
    let receivedUsage: unknown;
    const result = await proxy.complete([{ role: "user", content: "hi" }], {
      temperature: 0.2,
      promptCacheKey: "prefix-abc",
      enablePromptCacheKey: true,
      onUsage: (usage: unknown) => {
        receivedUsage = usage;
      },
    } as { temperature?: number });

    expect(result).toBe("ok");
    expect(seenOptions).toHaveLength(1);
    expect(seenOptions[0]).toMatchObject({
      temperature: 0.2,
      promptCacheKey: "prefix-abc",
      enablePromptCacheKey: true,
    });
    expect(receivedUsage).toEqual({
      promptTokens: 1000,
      completionTokens: 120,
      totalTokens: 1120,
      cachedPromptTokens: 800,
      uncachedPromptTokens: 200,
      cacheHitRate: 0.8,
    });
    expect(loadedConfig.homeDir).toBe(homeDir);
  });
});

describe("secrets.json 容错", () => {
  it("文件损坏时隔离为 .corrupt 并按空配置处理", async () => {
    const { homeDir, store } = await setup();
    await writeFile(join(homeDir, "secrets.json"), "{ not json !!!");

    const providers = store.list();

    expect(providers.every((provider) => provider.source === "config")).toBe(true);
    const corrupt = await readFile(join(homeDir, "secrets.json.corrupt"), "utf8");
    expect(corrupt).toBe("{ not json !!!");
    await expect(readFile(join(homeDir, "secrets.json"), "utf8")).rejects.toThrow();
  });

  it("已有 .corrupt 时仍能隔离新的损坏文件", async () => {
    const { homeDir, store } = await setup();
    await writeFile(join(homeDir, "secrets.json.corrupt"), "{ old corrupt }");
    await writeFile(join(homeDir, "secrets.json"), "{ not json again !!!");

    const providers = store.list();

    expect(providers.every((provider) => provider.source === "config")).toBe(true);
    expect(await readFile(join(homeDir, "secrets.json.corrupt"), "utf8")).toBe(
      "{ not json again !!!",
    );
    await expect(readFile(join(homeDir, "secrets.json"), "utf8")).rejects.toThrow();
  });

  it("空目录与含旧版/空字符串字段的 config.toml、secrets.json 可正常读取", async () => {
    const emptyDir = await mkdtemp(join(tmpdir(), "freestyle-empty-home-"));
    tempDirs.push(emptyDir);
    const loadedEmpty = loadConfig({ homeDir: emptyDir });
    const emptyStore = createProviderStore({
      homeDir: emptyDir,
      config: loadedEmpty.config,
      env: {},
    });
    expect(emptyStore.list()).toEqual([]);

    const legacyDir = await mkdtemp(join(tmpdir(), "freestyle-legacy-home-"));
    tempDirs.push(legacyDir);
    await writeFile(
      join(legacyDir, "config.toml"),
      `[image.providers.legacy]
label = ""
baseURL = "https://api.example.com/v1"
model = "legacy-model"
size = ""
quality = ""
aspectRatio = ""
`,
    );
    await writeFile(
      join(legacyDir, "secrets.json"),
      JSON.stringify({
        version: 1,
        defaults: { image: "google" },
        providers: {
          google: {
            id: "google",
            kind: "image",
            label: "Gemini",
            baseURL: "https://generativelanguage.googleapis.com/v1beta",
            model: "gemini-2.5-flash-image",
            flavor: "gemini",
            apiKey: "gem-key",
            size: "",
            quality: "",
            aspectRatio: "",
          },
          broken: {
            kind: "image",
          },
        },
      }),
    );

    const loadedLegacy = loadConfig({ homeDir: legacyDir });
    const legacyStore = createProviderStore({
      homeDir: legacyDir,
      config: loadedLegacy.config,
      env: {},
    });
    const list = legacyStore.list();
    expect(list.some((p) => p.id === "google" && p.flavor === "gemini" && p.isDefault)).toBe(true);
    expect(list.some((p) => p.id === "broken")).toBe(false);
  });

  it("支持 OpenRouter 协议配置，优先请求 /images/models 并在失败时回退 /models", async () => {
    const seenUrls: string[] = [];
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-openrouter-"));
    tempDirs.push(homeDir);

    let mode: "primary" | "fallback" = "primary";
    const store = createProviderStore({
      homeDir,
      config: Config.parse({}),
      env: {},
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        seenUrls.push(url);
        seenHeaders.push(init?.headers as Record<string, string> | undefined);
        if (mode === "fallback" && url.endsWith("/images/models")) {
          return { ok: false, status: 404, text: async () => "not found" } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: [
                { id: "openai/gpt-image-2.6-sunburst" },
                { id: "google/gemini-nano-banana-3" },
              ],
            }),
        } as unknown as Response;
      }) as unknown as typeof fetch,
    });

    const providers = await store.save({
      id: "openrouter",
      kind: "image",
      label: "OpenRouter（聚合直连）",
      model: "openai/gpt-image-2.6-sunburst",
      flavor: "openrouter",
      apiKey: "sk-or-test-key",
      aspectRatio: "9:16",
      quality: "medium",
      makeDefault: true,
    });

    const view = providers.find((provider) => provider.id === "openrouter");
    expect(view?.flavor).toBe("openrouter");
    expect(view?.baseURL).toBe("https://openrouter.ai/api/v1");
    expect(view?.apiKeyEnv).toBe("OPENROUTER_API_KEY");
    expect(view?.aspectRatio).toBe("9:16");
    expect(view?.quality).toBe("medium");

    const primaryRes = await store.test("openrouter");
    expect(primaryRes.ok).toBe(true);
    expect(primaryRes.models).toEqual([
      "openai/gpt-image-2.6-sunburst",
      "google/gemini-nano-banana-3",
    ]);
    expect(seenUrls[0]).toBe("https://openrouter.ai/api/v1/images/models");
    expect(seenHeaders[0]?.Authorization).toBe("Bearer sk-or-test-key");

    mode = "fallback";
    const fallbackRes = await store.test("openrouter");
    expect(fallbackRes.ok).toBe(true);
    expect(seenUrls.slice(1)).toEqual([
      "https://openrouter.ai/api/v1/images/models",
      "https://openrouter.ai/api/v1/models",
    ]);
  });
});
