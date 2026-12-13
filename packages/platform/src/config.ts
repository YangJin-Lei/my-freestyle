import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "@freestyle/core";
import { parse as parseToml } from "smol-toml";

export const ImageProviderConfig = z.object({
  label: z.string().min(1).optional(),
  baseURL: z.string().min(1),
  model: z.string().min(1),
  flavor: z.enum(["openai", "cloudflare", "gemini"]).optional(),
  apiKeyEnv: z.string().min(1).optional(),
  mode: z.enum(["generations", "edits"]).default("generations"),
  referenceField: z.string().min(1).default("image"),
  size: z.string().min(1).optional(),
  quality: z.string().min(1).optional(),
  aspectRatio: z.string().min(1).optional(),
  extra: z.record(z.string(), z.unknown()).default({}),
});
export type ImageProviderConfig = z.infer<typeof ImageProviderConfig>;

export const DEFAULT_IMAGE_PROVIDERS = {
  openai: {
    label: "OpenAI GPT Image",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-image-1",
    apiKeyEnv: "OPENAI_API_KEY",
    mode: "edits",
    referenceField: "image",
    extra: {},
  },
  doubao: {
    label: "字节豆包 Seedream",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seedream-4-0-250828",
    apiKeyEnv: "ARK_API_KEY",
    mode: "generations",
    referenceField: "image",
    extra: {},
  },
  dashscope: {
    label: "阿里通义万相",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "wanx2.1-t2i-turbo",
    apiKeyEnv: "DASHSCOPE_API_KEY",
    mode: "generations",
    referenceField: "image",
    extra: {},
  },
  hunyuan: {
    label: "腾讯混元",
    baseURL: "https://api.hunyuan.cloud.tencent.com/v1",
    model: "hunyuan-image",
    apiKeyEnv: "HUNYUAN_API_KEY",
    mode: "generations",
    referenceField: "image",
    extra: {},
  },
  google: {
    label: "Google Gemini（Nano Banana）",
    baseURL: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash-image",
    flavor: "gemini",
    apiKeyEnv: "GEMINI_API_KEY",
    mode: "generations",
    referenceField: "image",
    extra: {},
  },
} as const satisfies Record<string, ImageProviderConfig>;

export const Config = z.object({
  server: z
    .object({
      host: z.string().default("127.0.0.1"),
      port: z.number().int().min(1).max(65535).default(3456),
    })
    .default({ host: "127.0.0.1", port: 3456 }),
  storage: z
    .object({
      dataDir: z.string().optional(),
      databaseFile: z.string().default("freestyle.db"),
    })
    .default({ databaseFile: "freestyle.db" }),
  image: z
    .object({
      default: z.string().min(1).optional(),
      providers: z.record(z.string(), ImageProviderConfig).default({}),
    })
    .default({ providers: {} }),
  modules: z.object({ enabled: z.array(z.string()).default([]) }).default({ enabled: [] }),
  packs: z.object({ enabled: z.array(z.string()).default([]) }).default({ enabled: [] }),
});
export type Config = z.infer<typeof Config>;

export interface ResolvedImageProvider {
  readonly id: string;
  readonly label: string;
  readonly baseURL: string;
  readonly model: string;
  readonly flavor?: "openai" | "cloudflare" | "gemini";
  readonly mode: "generations" | "edits";
  readonly referenceField: string;
  readonly size?: string;
  readonly quality?: string;
  readonly aspectRatio?: string;
  readonly extra: Readonly<Record<string, unknown>>;
  readonly apiKeyEnv: string;
  readonly apiKey?: string;
  readonly configured: boolean;
}

export function listImageProviders(
  config: Config,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedImageProvider[] {
  return Object.entries(config.image.providers).map(([id, provider]) => {
    const apiKeyEnv =
      provider.apiKeyEnv ?? `${id.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}_API_KEY`;
    const apiKey = env[apiKeyEnv];
    return {
      id,
      label: provider.label ?? id,
      baseURL: provider.baseURL,
      model: provider.model,
      flavor: provider.flavor,
      mode: provider.mode,
      referenceField: provider.referenceField,
      size: provider.size,
      quality: provider.quality,
      aspectRatio: provider.aspectRatio,
      extra: provider.extra,
      apiKeyEnv,
      apiKey,
      configured: Boolean(apiKey),
    };
  });
}

export function resolveImageProvider(
  config: Config,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedImageProvider | undefined {
  const providers = listImageProviders(config, env);
  const preferred = env.FREESTYLE_IMAGE_PROVIDER ?? config.image.default;
  if (preferred) {
    return providers.find((provider) => provider.id === preferred && provider.configured);
  }
  return providers.find((provider) => provider.configured);
}

export interface LoadedConfig {
  readonly config: Config;
  readonly homeDir: string;
  readonly dataDir: string;
  readonly databasePath: string;
  readonly configPath: string;
  readonly envPath: string;
  readonly envLoaded: boolean;
}

export interface LoadConfigOptions {
  readonly homeDir?: string;
  readonly configPath?: string;
}

export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const homeDir = options.homeDir ?? process.env.FREESTYLE_HOME ?? join(homedir(), ".my-freestyle");
  const configPath = options.configPath ?? join(homeDir, "config.toml");
  const envPath = join(homeDir, ".env");

  let envLoaded = false;
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
    envLoaded = true;
  }

  let raw: unknown = {};
  if (existsSync(configPath)) {
    raw = parseToml(readFileSync(configPath, "utf8"));
  }

  const parsed = Config.parse(raw);
  const config: Config = {
    ...parsed,
    image: {
      ...parsed.image,
      providers: { ...DEFAULT_IMAGE_PROVIDERS, ...parsed.image.providers },
    },
  };
  const dataDir = config.storage.dataDir ? resolve(homeDir, config.storage.dataDir) : homeDir;
  mkdirSync(dataDir, { recursive: true });

  const databasePath = resolve(dataDir, config.storage.databaseFile);
  mkdirSync(dirname(databasePath), { recursive: true });

  return { config, homeDir, dataDir, databasePath, configPath, envPath, envLoaded };
}
