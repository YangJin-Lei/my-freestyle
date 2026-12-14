import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { chmod, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type ImageGenerator,
  type LLMMessage,
  type LLMProvider,
  type ProviderRuntime,
  z,
} from "@freestyle/core";
import { type Config, listImageProviders, type ResolvedImageProvider } from "./config";

export const ProviderKindSchema = z.enum(["image", "text", "video"]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

export const ProviderModeSchema = z.enum(["generations", "edits"]);
export type ProviderMode = z.infer<typeof ProviderModeSchema>;

export const ProviderFlavorSchema = z.enum(["openai", "cloudflare", "gemini", "openrouter"]);
export type ProviderFlavor = z.infer<typeof ProviderFlavorSchema>;

export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export function cloudflareBaseURL(accountId: string, kind: ProviderKind): string {
  const root = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai`;
  return kind === "text" ? `${root}/v1` : root;
}

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
);

const StoredProviderSchema = z.object({
  id: z.string().min(1),
  kind: ProviderKindSchema,
  label: z.string().min(1),
  baseURL: z.string().min(1),
  model: z.string().min(1),
  flavor: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    ProviderFlavorSchema.default("openai"),
  ),
  accountId: optionalNonEmptyString,
  apiKey: z.string().optional(),
  apiKeyEnv: optionalNonEmptyString,
  mode: ProviderModeSchema.default("generations"),
  referenceField: z.string().min(1).default("image"),
  size: optionalNonEmptyString,
  quality: optionalNonEmptyString,
  aspectRatio: optionalNonEmptyString,
  sharedText: z.boolean().default(false),
  extra: z.record(z.string(), z.unknown()).default({}),
});
export type StoredProvider = z.infer<typeof StoredProviderSchema>;

export const SaveProviderInputSchema = z.object({
  kind: ProviderKindSchema,
  label: z.string().min(1),
  baseURL: z.string().optional(),
  model: z.string().min(1),
  flavor: ProviderFlavorSchema.optional(),
  accountId: z.string().optional(),
  apiKey: z.string().optional(),
  clearApiKey: z.boolean().optional(),
  apiKeyEnv: z.string().optional(),
  mode: ProviderModeSchema.optional(),
  referenceField: z.string().optional(),
  size: z.string().optional(),
  quality: z.string().optional(),
  aspectRatio: z.string().optional(),
  sharedText: z.boolean().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
  makeDefault: z.boolean().optional(),
});

const SecretsFileSchema = z.object({
  version: z.literal(1).default(1),
  defaults: z.record(z.string(), z.string()).default({}),
  providers: z.record(z.string(), StoredProviderSchema).default({}),
});
type SecretsFile = z.infer<typeof SecretsFileSchema>;

export type ProviderSource = "settings" | "config";
export type ProviderKeySource = "settings" | "env" | "none";

export interface ProviderView {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly label: string;
  readonly baseURL: string;
  readonly model: string;
  readonly flavor: ProviderFlavor;
  readonly accountId?: string;
  readonly mode: ProviderMode;
  readonly referenceField: string;
  readonly size?: string;
  readonly quality?: string;
  readonly aspectRatio?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly sharedText: boolean;
  readonly apiKeyEnv: string;
  readonly keySource: ProviderKeySource;
  readonly keyMasked?: string;
  readonly configured: boolean;
  readonly source: ProviderSource;
  readonly editable: boolean;
  readonly isDefault: boolean;
}

export interface ResolvedProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly label: string;
  readonly baseURL: string;
  readonly model: string;
  readonly flavor: ProviderFlavor;
  readonly accountId?: string;
  readonly apiKey: string;
  readonly apiKeyEnv: string;
  readonly mode: ProviderMode;
  readonly referenceField: string;
  readonly size?: string;
  readonly quality?: string;
  readonly aspectRatio?: string;
  readonly extra: Readonly<Record<string, unknown>>;
  readonly sharedText: boolean;
  readonly source: ProviderSource;
}

export interface ProviderTestResult {
  readonly ok: boolean;
  readonly message: string;
  readonly status?: number;
  readonly models?: readonly string[];
}

export interface SaveProviderInput {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly label: string;
  readonly baseURL?: string;
  readonly model: string;
  readonly flavor?: ProviderFlavor;
  readonly accountId?: string;
  readonly apiKey?: string;
  readonly clearApiKey?: boolean;
  readonly apiKeyEnv?: string;
  readonly mode?: ProviderMode;
  readonly referenceField?: string;
  readonly size?: string;
  readonly quality?: string;
  readonly aspectRatio?: string;
  readonly sharedText?: boolean;
  readonly extra?: Record<string, unknown>;
  readonly makeDefault?: boolean;
}

export interface ProviderStore {
  readonly secretsPath: string;
  list(): readonly ProviderView[];
  save(input: SaveProviderInput): Promise<readonly ProviderView[]>;
  remove(id: string): Promise<readonly ProviderView[]>;
  setDefault(kind: ProviderKind, id: string | undefined): Promise<readonly ProviderView[]>;
  test(id: string): Promise<ProviderTestResult>;
  resolveImage(): ResolvedProvider | undefined;
  resolveText(): ResolvedProvider | undefined;
}

export interface CreateProviderStoreOptions {
  readonly homeDir: string;
  readonly config: Config;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof fetch;
  readonly testTimeoutMs?: number;
}

interface ProviderEntry {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly label: string;
  readonly baseURL: string;
  readonly model: string;
  readonly flavor: ProviderFlavor;
  readonly accountId?: string;
  readonly apiKey?: string;
  readonly apiKeyEnv: string;
  readonly keySource: ProviderKeySource;
  readonly mode: ProviderMode;
  readonly referenceField: string;
  readonly size?: string;
  readonly quality?: string;
  readonly aspectRatio?: string;
  readonly sharedText: boolean;
  readonly extra: Readonly<Record<string, unknown>>;
  readonly source: ProviderSource;
}

const EMPTY_SECRETS: SecretsFile = { version: 1, defaults: {}, providers: {} };

function defaultApiKeyEnv(id: string): string {
  return `${id.replace(/[^a-zA-Z0-9]/g, "_").toUpperCase()}_API_KEY`;
}

function uniqueCorruptBackup(corruptPath: string): string {
  return `${corruptPath}.${process.pid}.${Date.now()}.${randomUUID()}`;
}

function quarantineSecrets(path: string): void {
  const corruptPath = `${path}.corrupt`;
  try {
    if (existsSync(corruptPath)) {
      renameSync(corruptPath, uniqueCorruptBackup(corruptPath));
    }
    renameSync(path, corruptPath);
  } catch {
    try {
      renameSync(path, uniqueCorruptBackup(corruptPath));
    } catch {
      // 隔离失败不应阻断启动，最坏情况与之前行为一致。
    }
  }
}

function salvageLegacySecrets(raw: unknown): SecretsFile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const rawProviders =
    record.providers && typeof record.providers === "object" && !Array.isArray(record.providers)
      ? (record.providers as Record<string, unknown>)
      : {};
  const providers: Record<string, StoredProvider> = {};
  for (const [id, entry] of Object.entries(rawProviders)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const candidate = StoredProviderSchema.safeParse({ id, ...(entry as Record<string, unknown>) });
    if (candidate.success) {
      providers[id] = candidate.data;
    }
  }
  const rawDefaults =
    record.defaults && typeof record.defaults === "object" && !Array.isArray(record.defaults)
      ? (record.defaults as Record<string, unknown>)
      : {};
  const defaults: Record<string, string> = {};
  for (const [kind, value] of Object.entries(rawDefaults)) {
    if (typeof value === "string" && value.trim()) {
      defaults[kind] = value;
    }
  }
  return { version: 1, defaults, providers };
}

function readSecrets(path: string): SecretsFile {
  if (!existsSync(path)) {
    return { ...EMPTY_SECRETS, defaults: {}, providers: {} };
  }
  try {
    const content = readFileSync(path, "utf8");
    if (!content.trim()) {
      return { ...EMPTY_SECRETS, defaults: {}, providers: {} };
    }
    const raw = JSON.parse(content) as unknown;
    const parsed = SecretsFileSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
    const salvaged = salvageLegacySecrets(raw);
    if (salvaged) {
      console.warn(
        `[providers] secrets.json partial schema mismatch, salvaged valid entries: ${path}`,
      );
      return salvaged;
    }
    console.warn(`[providers] secrets.json invalid schema, quarantining: ${parsed.error.message}`);
    quarantineSecrets(path);
    return { ...EMPTY_SECRETS, defaults: {}, providers: {} };
  } catch (error) {
    console.warn(`[providers] failed to read secrets.json, quarantining: ${String(error)}`);
    quarantineSecrets(path);
    return { ...EMPTY_SECRETS, defaults: {}, providers: {} };
  }
}

async function writeSecrets(path: string, data: SecretsFile): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await rename(tempPath, path);
  if (process.platform !== "win32") {
    try {
      await chmod(path, 0o600);
    } catch {
      // 某些文件系统不支持权限调整，忽略即可。
    }
  }
}

function maskKey(key: string): string {
  const tail = key.slice(-4);
  return tail.length >= 4 ? `••••••${tail}` : "••••••";
}

function stringExtra(extra: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = extra[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function defaultEnvForFlavor(id: string, flavor: ProviderFlavor): string {
  if (flavor === "cloudflare") {
    return "CLOUDFLARE_API_TOKEN";
  }
  if (flavor === "gemini") {
    return "GEMINI_API_KEY";
  }
  if (flavor === "openrouter") {
    return "OPENROUTER_API_KEY";
  }
  return defaultApiKeyEnv(id);
}

function storedEntry(
  provider: StoredProvider,
  env: Readonly<Record<string, string | undefined>>,
): ProviderEntry {
  const apiKeyEnv = provider.apiKeyEnv ?? defaultEnvForFlavor(provider.id, provider.flavor);
  const savedKey = provider.apiKey?.trim();
  const envKey = env[apiKeyEnv]?.trim();
  const apiKey = savedKey || envKey || undefined;
  return {
    id: provider.id,
    kind: provider.kind,
    label: provider.label,
    baseURL: provider.baseURL.replace(/\/+$/, ""),
    model: provider.model,
    flavor: provider.flavor,
    accountId: provider.accountId,
    apiKey,
    apiKeyEnv,
    keySource: savedKey ? "settings" : envKey ? "env" : "none",
    mode: provider.mode,
    referenceField: provider.referenceField,
    size: provider.size,
    quality: provider.quality ?? stringExtra(provider.extra, "quality"),
    aspectRatio: provider.aspectRatio ?? stringExtra(provider.extra, "aspectRatio"),
    sharedText: provider.sharedText,
    extra: provider.extra,
    source: "settings",
  };
}

function configEntry(provider: ResolvedImageProvider): ProviderEntry {
  const apiKey = provider.apiKey?.trim() || undefined;
  return {
    id: provider.id,
    kind: "image",
    label: provider.label,
    baseURL: provider.baseURL.replace(/\/+$/, ""),
    model: provider.model,
    flavor: provider.flavor ?? "openai",
    apiKey,
    apiKeyEnv: provider.apiKeyEnv,
    keySource: apiKey ? "env" : "none",
    mode: provider.mode,
    referenceField: provider.referenceField,
    size: provider.size,
    quality: provider.quality ?? stringExtra(provider.extra, "quality"),
    aspectRatio: provider.aspectRatio ?? stringExtra(provider.extra, "aspectRatio"),
    sharedText: false,
    extra: provider.extra,
    source: "config",
  };
}

function toView(entry: ProviderEntry, activeId: string | undefined): ProviderView {
  return {
    id: entry.id,
    kind: entry.kind,
    label: entry.label,
    baseURL: entry.baseURL,
    model: entry.model,
    flavor: entry.flavor,
    accountId: entry.accountId,
    mode: entry.mode,
    referenceField: entry.referenceField,
    size: entry.size,
    quality: entry.quality,
    aspectRatio: entry.aspectRatio,
    ...(Object.keys(entry.extra).length > 0 ? { extra: entry.extra } : {}),
    sharedText: entry.sharedText,
    apiKeyEnv: entry.apiKeyEnv,
    keySource: entry.keySource,
    keyMasked: entry.apiKey ? maskKey(entry.apiKey) : undefined,
    configured: Boolean(entry.apiKey),
    source: entry.source,
    editable: entry.source === "settings",
    isDefault: entry.id === activeId,
  };
}

function toResolved(entry: ProviderEntry): ResolvedProvider | undefined {
  if (!entry.apiKey) {
    return undefined;
  }
  return {
    id: entry.id,
    kind: entry.kind,
    label: entry.label,
    baseURL: entry.baseURL,
    model: entry.model,
    flavor: entry.flavor,
    accountId: entry.accountId,
    apiKey: entry.apiKey,
    apiKeyEnv: entry.apiKeyEnv,
    mode: entry.mode,
    referenceField: entry.referenceField,
    size: entry.size,
    quality: entry.quality,
    aspectRatio: entry.aspectRatio,
    extra: entry.extra,
    sharedText: entry.sharedText,
    source: entry.source,
  };
}

export function createProviderStore(options: CreateProviderStoreOptions): ProviderStore {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;
  const secretsPath = join(options.homeDir, "secrets.json");
  const timeoutMs = options.testTimeoutMs ?? 15_000;

  function collectEntries(secrets: SecretsFile): ProviderEntry[] {
    const stored = Object.values(secrets.providers).map((provider) => storedEntry(provider, env));
    const storedIds = new Set(stored.map((entry) => entry.id));
    const configured = listImageProviders(options.config, env)
      .filter((provider) => !storedIds.has(provider.id))
      .map(configEntry);
    return [...stored, ...configured];
  }

  function activeId(
    kind: ProviderKind,
    entries: readonly ProviderEntry[],
    secrets: SecretsFile,
  ): string | undefined {
    const configured = (id: string | undefined): ProviderEntry | undefined =>
      id ? entries.find((entry) => entry.id === id && entry.apiKey) : undefined;

    if (kind === "image") {
      const fromEnv = configured(env.FREESTYLE_IMAGE_PROVIDER);
      if (fromEnv) {
        return fromEnv.id;
      }
    }

    const preferred = configured(secrets.defaults[kind]);
    if (preferred) {
      return preferred.id;
    }

    if (kind === "image") {
      const fromConfig = configured(options.config.image.default);
      if (fromConfig) {
        return fromConfig.id;
      }
    }

    const direct = entries.find((entry) => entry.kind === kind && entry.apiKey);
    if (direct) {
      return direct.id;
    }
    if (kind === "text") {
      return entries.find((entry) => entry.kind === "image" && entry.sharedText && entry.apiKey)
        ?.id;
    }
    return undefined;
  }

  function listWith(secrets: SecretsFile): readonly ProviderView[] {
    const entries = collectEntries(secrets);
    const imageActive = activeId("image", entries, secrets);
    const textActive = activeId("text", entries, secrets);
    const videoActive = activeId("video", entries, secrets);
    const byKind: Record<ProviderKind, string | undefined> = {
      image: imageActive,
      text: textActive,
      video: videoActive,
    };
    return entries
      .filter((entry) => entry.source === "settings" || entry.apiKey)
      .map((entry) => toView(entry, byKind[entry.kind]));
  }

  function resolvedWith(
    id: string | undefined,
    secrets: SecretsFile,
  ): ResolvedProvider | undefined {
    if (!id) {
      return undefined;
    }
    const entry = collectEntries(secrets).find((item) => item.id === id);
    return entry ? toResolved(entry) : undefined;
  }

  return {
    secretsPath,

    list() {
      return listWith(readSecrets(secretsPath));
    },

    async save(input) {
      const secrets = readSecrets(secretsPath);
      const id = input.id.trim();
      if (!id) {
        throw new Error("provider_id_missing");
      }
      const existing = secrets.providers[id];
      if (existing && existing.kind !== input.kind) {
        throw new Error(`provider_kind_mismatch:${id}`);
      }

      const flavor = input.flavor ?? existing?.flavor ?? "openai";
      const accountId = input.accountId?.trim() || existing?.accountId;
      let baseURL: string;
      if (flavor === "cloudflare") {
        if (!accountId) {
          throw new Error("cloudflare_account_id_missing");
        }
        baseURL = cloudflareBaseURL(accountId, input.kind);
      } else if (flavor === "gemini") {
        const rawBaseURL = input.baseURL?.trim() || existing?.baseURL || DEFAULT_GEMINI_BASE_URL;
        baseURL = rawBaseURL.replace(/\/+$/, "");
      } else if (flavor === "openrouter") {
        const rawBaseURL =
          input.baseURL?.trim() || existing?.baseURL || DEFAULT_OPENROUTER_BASE_URL;
        baseURL = rawBaseURL.replace(/\/+$/, "");
      } else {
        const rawBaseURL = input.baseURL?.trim() || existing?.baseURL || "";
        if (!rawBaseURL) {
          throw new Error("provider_base_url_missing");
        }
        baseURL = rawBaseURL.replace(/\/+$/, "");
      }

      const apiKey = input.clearApiKey
        ? undefined
        : input.apiKey?.trim()
          ? input.apiKey.trim()
          : existing?.apiKey;
      const quality =
        input.quality !== undefined ? input.quality.trim() || undefined : existing?.quality;
      const aspectRatio =
        input.aspectRatio !== undefined
          ? input.aspectRatio.trim() || undefined
          : existing?.aspectRatio;
      const record = StoredProviderSchema.parse({
        id,
        kind: input.kind,
        label: input.label.trim() || existing?.label || id,
        baseURL,
        model: input.model.trim() || existing?.model,
        flavor,
        accountId: flavor === "cloudflare" ? accountId : undefined,
        apiKey,
        apiKeyEnv:
          input.apiKeyEnv?.trim() ||
          existing?.apiKeyEnv ||
          (flavor === "cloudflare"
            ? "CLOUDFLARE_API_TOKEN"
            : flavor === "gemini"
              ? "GEMINI_API_KEY"
              : flavor === "openrouter"
                ? "OPENROUTER_API_KEY"
                : undefined),
        mode: input.mode ?? existing?.mode ?? "generations",
        referenceField: input.referenceField ?? existing?.referenceField ?? "image",
        size: input.size !== undefined ? input.size.trim() || undefined : existing?.size,
        quality,
        aspectRatio,
        sharedText: input.sharedText ?? existing?.sharedText ?? false,
        extra: input.extra ?? existing?.extra ?? {},
      });

      const next: SecretsFile = {
        version: 1,
        defaults: { ...secrets.defaults },
        providers: { ...secrets.providers, [id]: record },
      };
      if (input.makeDefault) {
        next.defaults[record.kind] = id;
      }
      await writeSecrets(secretsPath, next);
      return listWith(next);
    },

    async remove(id) {
      const secrets = readSecrets(secretsPath);
      if (!secrets.providers[id]) {
        throw new Error(`provider_not_found:${id}`);
      }
      const providers = { ...secrets.providers };
      delete providers[id];
      const defaults = { ...secrets.defaults };
      for (const [kind, value] of Object.entries(defaults)) {
        if (value === id) {
          delete defaults[kind];
        }
      }
      const next: SecretsFile = { version: 1, defaults, providers };
      await writeSecrets(secretsPath, next);
      return listWith(next);
    },

    async setDefault(kind, id) {
      const secrets = readSecrets(secretsPath);
      const entry = id ? collectEntries(secrets).find((item) => item.id === id) : undefined;
      if (id && (!entry || entry.kind !== kind || !entry.apiKey)) {
        throw new Error(`provider_not_ready:${id}`);
      }
      const defaults = { ...secrets.defaults };
      if (id) {
        defaults[kind] = id;
      } else {
        delete defaults[kind];
      }
      const next: SecretsFile = { version: 1, defaults, providers: secrets.providers };
      await writeSecrets(secretsPath, next);
      return listWith(next);
    },

    async test(id) {
      const secrets = readSecrets(secretsPath);
      const entry = collectEntries(secrets).find((item) => item.id === id);
      if (!entry) {
        throw new Error(`provider_not_found:${id}`);
      }
      if (!entry.apiKey) {
        return { ok: false, message: "还没有填写 API Key" };
      }

      const isCloudflare = entry.flavor === "cloudflare";
      const isGemini = entry.flavor === "gemini";
      const isOpenRouter = entry.flavor === "openrouter";
      const url = isCloudflare
        ? entry.accountId
          ? `https://api.cloudflare.com/client/v4/accounts/${entry.accountId}/ai/models/search?per_page=1`
          : "https://api.cloudflare.com/client/v4/user/tokens/verify"
        : isOpenRouter
          ? `${entry.baseURL}/images/models`
          : `${entry.baseURL}/models`;
      const headers: Record<string, string> = isGemini
        ? {
            "x-goog-api-key": entry.apiKey,
            Accept: "application/json",
          }
        : {
            Authorization: `Bearer ${entry.apiKey}`,
            Accept: "application/json",
          };
      try {
        let response = await fetchImpl(url, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        let text = await response.text();
        if (isOpenRouter && !response.ok) {
          response = await fetchImpl(`${entry.baseURL}/models`, {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          });
          text = await response.text();
        }
        if (!response.ok) {
          const detail = text.trim().slice(0, 160);
          const hint =
            response.status === 401 || response.status === 403
              ? "密钥无效或没有权限"
              : `服务返回 HTTP ${response.status}`;
          return {
            ok: false,
            status: response.status,
            message: detail ? `${hint}：${detail}` : hint,
          };
        }

        if (isCloudflare) {
          return {
            ok: true,
            status: response.status,
            message: "Cloudflare 连接成功，Token 与 Account ID 可用",
          };
        }

        const models = parseModels(text);
        return {
          ok: true,
          status: response.status,
          message: models.length > 0 ? `连接成功，读取到 ${models.length} 个模型` : "连接成功",
          models,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          message:
            message.includes("aborted") || message.includes("timeout")
              ? "连接超时，请检查网络或 Base URL"
              : `连接失败：${message}`,
        };
      }
    },

    resolveImage() {
      const secrets = readSecrets(secretsPath);
      return resolvedWith(activeId("image", collectEntries(secrets), secrets), secrets);
    },

    resolveText() {
      const secrets = readSecrets(secretsPath);
      return resolvedWith(activeId("text", collectEntries(secrets), secrets), secrets);
    },
  };
}

function parseModels(text: string): readonly string[] {
  try {
    const body = JSON.parse(text) as {
      data?: readonly { id?: unknown }[];
      models?: readonly { name?: unknown }[];
    };
    if (Array.isArray(body.data)) {
      return body.data
        .map((item) => (typeof item.id === "string" ? item.id : undefined))
        .filter((id): id is string => Boolean(id))
        .slice(0, 12);
    }
    if (Array.isArray(body.models)) {
      return body.models
        .map((item) =>
          typeof item.name === "string" ? item.name.replace(/^models\//, "") : undefined,
        )
        .filter((id): id is string => Boolean(id))
        .slice(0, 12);
    }
    return [];
  } catch {
    return [];
  }
}

export interface ProviderRuntimeOptions {
  readonly store: Pick<ProviderStore, "resolveImage"> & Partial<Pick<ProviderStore, "resolveText">>;
  readonly createImageGenerator: (provider: ResolvedProvider) => ImageGenerator;
  readonly createLLMProvider?: (provider: ResolvedProvider) => LLMProvider;
}

export interface PlatformProviderRuntime extends ProviderRuntime {
  llm(): LLMProvider | undefined;
  text(): LLMProvider | undefined;
}

export function createProviderRuntime(options: ProviderRuntimeOptions): PlatformProviderRuntime {
  let cachedImage: { signature: string; generator: ImageGenerator } | undefined;
  let cachedLlm: { signature: string; llm: LLMProvider } | undefined;

  const resolveCurrentLlm = (): LLMProvider | undefined => {
    if (!options.store.resolveText || !options.createLLMProvider) {
      return undefined;
    }
    const provider = options.store.resolveText();
    if (!provider) {
      cachedLlm = undefined;
      return undefined;
    }
    const signature = JSON.stringify([
      provider.id,
      provider.kind,
      provider.flavor,
      provider.baseURL,
      provider.model,
      provider.apiKey,
      provider.sharedText,
      provider.extra,
    ]);
    if (cachedLlm?.signature === signature) {
      return cachedLlm.llm;
    }
    cachedLlm = { signature, llm: options.createLLMProvider(provider) };
    return cachedLlm.llm;
  };

  return {
    image() {
      const provider = options.store.resolveImage();
      if (!provider) {
        cachedImage = undefined;
        return undefined;
      }
      const signature = JSON.stringify([
        provider.id,
        provider.flavor,
        provider.baseURL,
        provider.model,
        provider.apiKey,
        provider.mode,
        provider.referenceField,
        provider.size,
        provider.quality,
        provider.aspectRatio,
        provider.extra,
      ]);
      if (cachedImage?.signature === signature) {
        return cachedImage.generator;
      }
      cachedImage = { signature, generator: options.createImageGenerator(provider) };
      return cachedImage.generator;
    },

    llm() {
      return resolveCurrentLlm();
    },

    text() {
      return resolveCurrentLlm();
    },
  };
}

/**
 * 动态 LLMProvider 代理：按次从 ProviderRuntime 获取当前最新实例，
 * 确保用户在设置页切换或更新文本服务后免重启即刻生效。
 */
export function createDynamicLLMProxy(runtime: Pick<PlatformProviderRuntime, "llm">): LLMProvider {
  const requireLlm = (): LLMProvider => {
    const active = runtime.llm();
    if (!active) {
      throw new Error("llm_provider_unconfigured");
    }
    return active;
  };

  return {
    get id() {
      return runtime.llm()?.id ?? "unconfigured";
    },
    get dataLeavesDevice() {
      return runtime.llm()?.dataLeavesDevice ?? true;
    },
    async complete(
      messages: readonly LLMMessage[],
      options?: { readonly temperature?: number; readonly [key: string]: unknown },
    ) {
      return await requireLlm().complete(messages, options);
    },
  };
}
