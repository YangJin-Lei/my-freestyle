import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  Config,
  createProviderRuntime,
  createProviderStore,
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
});
