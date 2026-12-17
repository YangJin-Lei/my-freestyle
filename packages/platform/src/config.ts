import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { MotionMode, z } from "@freestyle/core";
import { parse as parseToml } from "smol-toml";

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
);

const optionalFlavor = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.enum(["openai", "cloudflare", "gemini", "openrouter"]).optional(),
);

export const ImageProviderConfig = z.object({
  label: optionalNonEmptyString,
  baseURL: z.string().min(1),
  model: z.string().min(1),
  flavor: optionalFlavor,
  apiKeyEnv: optionalNonEmptyString,
  mode: z.enum(["generations", "edits"]).default("generations"),
  referenceField: z.string().min(1).default("image"),
  size: optionalNonEmptyString,
  quality: optionalNonEmptyString,
  aspectRatio: optionalNonEmptyString,
  extra: z.record(z.string(), z.unknown()).default({}),
});
export type ImageProviderConfig = z.infer<typeof ImageProviderConfig>;

export const DEFAULT_IMAGE_PROVIDERS = {
  openai: {
    label: "OpenAI GPT Image",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-image-2.6-sunburst",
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

export const VideoConfig = z
  .object({
    provider: z
      .enum(["disabled", "stub", "kling", "veo", "seedance", "generic_http"])
      .default("disabled"),
    baseUrl: optionalNonEmptyString,
    model: optionalNonEmptyString,
    apiKey: optionalNonEmptyString,
    supportedModes: z.array(MotionMode).min(1).max(2).optional(),
    minUsdPerSecond: z.number().nonnegative().optional(),
    maxUsdPerSecond: z.number().nonnegative().optional(),
    estimatedWaitSec: z.number().int().positive().optional(),
  })
  .refine(
    ({ minUsdPerSecond, maxUsdPerSecond }) =>
      (minUsdPerSecond === undefined && maxUsdPerSecond === undefined) ||
      (minUsdPerSecond !== undefined &&
        maxUsdPerSecond !== undefined &&
        minUsdPerSecond <= maxUsdPerSecond),
    { message: "Set both video price bounds in ascending order", path: ["maxUsdPerSecond"] },
  );
export type VideoConfig = z.infer<typeof VideoConfig>;

export const DEFAULT_EVALUATOR_TIMEOUT_MS = 15_000;

export const EvaluatorConfig = z.object({
  baseUrl: z.string().trim().min(1).default("http://127.0.0.1:8765"),
  enabled: z.boolean().default(true),
  timeoutMs: z.number().int().positive().max(2_147_483_647).default(DEFAULT_EVALUATOR_TIMEOUT_MS),
});
export type EvaluatorConfig = z.infer<typeof EvaluatorConfig>;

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
  scenes: z.object({ dir: optionalNonEmptyString }).default({}),
  video: VideoConfig.default({ provider: "disabled" }),
  evaluator: EvaluatorConfig.prefault({}),
  modules: z.object({ enabled: z.array(z.string()).default([]) }).default({ enabled: [] }),
  packs: z.object({ enabled: z.array(z.string()).default([]) }).default({ enabled: [] }),
  network: z
    .object({
      proxy: optionalNonEmptyString,
      noProxy: optionalNonEmptyString,
    })
    .default({}),
});
export type Config = z.infer<typeof Config>;

export interface ResolvedImageProvider {
  readonly id: string;
  readonly label: string;
  readonly baseURL: string;
  readonly model: string;
  readonly flavor?: "openai" | "cloudflare" | "gemini" | "openrouter";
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
    const content = readFileSync(configPath, "utf8");
    if (content.trim().length > 0) {
      try {
        raw = parseToml(content);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`config_parse_failed:${configPath}: ${message}`);
      }
    }
  }

  const parsedResult = Config.safeParse(raw);
  if (!parsedResult.success) {
    throw new Error(`config_invalid:${configPath}: ${parsedResult.error.message}`);
  }
  const parsed = parsedResult.data;
  const config: Config = {
    ...parsed,
    evaluator: {
      ...parsed.evaluator,
      baseUrl: process.env.FREESTYLE_EVALUATOR_URL?.trim() || parsed.evaluator.baseUrl,
    },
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
