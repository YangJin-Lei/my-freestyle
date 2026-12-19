import { randomUUID } from "node:crypto";
import {
  type AssetInfo,
  type AssetStore,
  type DataClass,
  type GeneratedImage,
  type HttpClient,
  ImageCap,
  type ImageExecutionOptions,
  ImageGenerationError,
  type ImageGenerator,
  type ImageParams,
  type ImageRef,
  type ImageRequest,
  imageJobFailure,
  type JobRef,
  type JobResult,
  type JobStore,
  readImageJobResult,
} from "@freestyle/core";

export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_OPENROUTER_IMAGE_MODEL = "openai/gpt-image-2.6-sunburst";
export const DEFAULT_OPENROUTER_TITLE = "my-freestyle";

export const SUPPORTED_ASPECT_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
] as const;
export type OpenRouterAspectRatio = (typeof SUPPORTED_ASPECT_RATIOS)[number];

const ASPECT_RATIO_TO_OPENAI_SIZE: Readonly<Record<string, string>> = {
  "1:1": "1024x1024",
  "2:3": "1024x1536",
  "3:4": "1024x1536",
  "4:5": "1024x1536",
  "9:16": "1024x1536",
  "3:2": "1536x1024",
  "4:3": "1536x1024",
  "5:4": "1536x1024",
  "16:9": "1536x1024",
  "21:9": "1536x1024",
};
const MODERN_OPENAI_RATIOS = [...SUPPORTED_ASPECT_RATIOS, "1:2", "2:1", "1:3", "3:1", "auto"];
const EXTENDED_GEMINI_RATIOS = [...SUPPORTED_ASPECT_RATIOS, "1:4", "4:1", "1:8", "8:1"];

export const DATA_CLASSES: ReadonlySet<DataClass> = new Set([
  "photos",
  "body_metrics",
  "foot_metrics",
  "head_face_metrics",
  "purchase_history",
  "product_images",
]);

export interface OpenRouterImageGeneratorOptions {
  readonly id?: string;
  readonly label?: string;
  readonly baseURL?: string;
  readonly model?: string;
  readonly apiKey: string;
  readonly size?: string;
  readonly aspectRatio?: string;
  readonly quality?: string;
  readonly resolution?: string;
  readonly referer?: string;
  readonly title?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly http?: HttpClient;
  readonly assets?: AssetStore;
  readonly jobs?: JobStore;
}

export type OpenRouterErrorCode =
  | "rate_limit"
  | "insufficient_credits"
  | "server_error"
  | "auth_error"
  | "bad_request"
  | "empty_response"
  | "timeout"
  | "transport_error"
  | "invalid_reference";

export interface OpenRouterImageErrorInit {
  readonly code: OpenRouterErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly detail?: string;
}

/**
 * OpenRouter 统一图像接口的结构化可诊断错误。
 * 区分 401/403 鉴权失败、402 余额不足、429 限流与 5xx 故障，并脱敏秘钥与图像载荷。
 */
export class OpenRouterImageError extends ImageGenerationError<OpenRouterErrorCode> {
  readonly detail?: string;

  constructor(init: OpenRouterImageErrorInit) {
    const suffix = [init.status !== undefined ? String(init.status) : undefined, init.detail]
      .filter(Boolean)
      .join(":");
    super(
      init.code,
      init.status,
      init.retryable,
      suffix
        ? `openrouter_image_error:${init.code}:${suffix}`
        : `openrouter_image_error:${init.code}`,
    );
    this.name = "OpenRouterImageError";
    this.detail = init.detail;
  }
}

interface OpenRouterImageItem {
  readonly b64_json?: string;
  readonly url?: string;
  readonly media_type?: string;
  readonly mime_type?: string;
}

interface OpenRouterUsage {
  readonly cost?: number;
  readonly [key: string]: unknown;
}

interface OpenRouterResponseBody {
  readonly data?: readonly OpenRouterImageItem[];
  readonly usage?: OpenRouterUsage;
  readonly error?: {
    readonly code?: number | string;
    readonly message?: string;
  };
  readonly message?: string;
}

function parseDataUrl(uri: string): { mime: string; base64: string } | undefined {
  const match = /^data:([^;,]+)(?:;[^;,]+)*;base64,(.*)$/s.exec(uri);
  if (!match) {
    return undefined;
  }
  const mime = (match[1] ?? "image/png").trim() || "image/png";
  const base64 = (match[2] ?? "").replace(/\s+/g, "");
  if (!base64) {
    return undefined;
  }
  return { mime, base64 };
}

function extractAssetId(uri: string): string | undefined {
  const apiMatch = /^\/api\/assets\/([^/?#]+)$/.exec(uri);
  if (apiMatch?.[1]) {
    return apiMatch[1];
  }
  const schemeMatch = /^asset:(?:\/\/)?([^/?#]+)$/.exec(uri);
  return schemeMatch?.[1];
}

async function resolveReferenceDataUrl(
  reference: ImageRef,
  assets: AssetStore | undefined,
): Promise<string> {
  const parsed = parseDataUrl(reference.uri);
  if (parsed) {
    return `data:${parsed.mime};base64,${parsed.base64}`;
  }
  if (assets) {
    const assetId = extractAssetId(reference.uri);
    if (assetId) {
      const stored = await assets.get(assetId);
      if (stored) {
        const mime = stored.info.mime || "image/png";
        const base64 = Buffer.from(stored.bytes).toString("base64");
        return `data:${mime};base64,${base64}`;
      }
    }
  }
  throw new OpenRouterImageError({
    code: "invalid_reference",
    retryable: false,
    detail: "reference_unavailable",
  });
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function nearestAspectRatio(
  width: number,
  height: number,
  supported: readonly string[] = SUPPORTED_ASPECT_RATIOS,
): string {
  const divisor = gcd(width, height);
  const reduced = `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
  if (supported.includes(reduced)) {
    return reduced;
  }
  const target = width / height;
  let best = "1:1";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of supported) {
    const [w, h] = candidate.split(":").map(Number);
    if (!w || !h) {
      continue;
    }
    const diff = Math.abs(Math.log(w / h / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

function parseAspectOrSize(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d+:\d+$/.test(trimmed)) {
    return trimmed;
  }
  const dims = /^(\d+)x(\d+)$/i.exec(trimmed);
  if (dims) {
    return nearestAspectRatio(Number(dims[1]), Number(dims[2]));
  }
  return undefined;
}

function resolveAspectRatio(
  request: Pick<ImageRequest, "params">,
  options: OpenRouterImageGeneratorOptions,
  supported?: readonly string[],
): string | undefined {
  const reqExtra = request.params?.extra;
  if (typeof reqExtra?.aspect_ratio === "string" && reqExtra.aspect_ratio.trim()) {
    return reqExtra.aspect_ratio.trim();
  }
  if (typeof reqExtra?.aspectRatio === "string" && reqExtra.aspectRatio.trim()) {
    return reqExtra.aspectRatio.trim();
  }
  if (request.params?.width && request.params?.height) {
    return nearestAspectRatio(request.params.width, request.params.height, supported);
  }
  if (options.aspectRatio?.trim()) {
    return options.aspectRatio.trim();
  }
  if (typeof options.extra?.aspect_ratio === "string" && options.extra.aspect_ratio.trim()) {
    return options.extra.aspect_ratio.trim();
  }
  if (typeof options.extra?.aspectRatio === "string" && options.extra.aspectRatio.trim()) {
    return options.extra.aspectRatio.trim();
  }
  if (typeof reqExtra?.size === "string") {
    const parsed = parseAspectOrSize(reqExtra.size);
    if (parsed) {
      return parsed;
    }
  }
  return parseAspectOrSize(options.size);
}

function resolveOpenAISize(
  request: Pick<ImageRequest, "params">,
  options: OpenRouterImageGeneratorOptions,
): string | undefined {
  for (const candidate of [request.params?.extra?.size, options.size, options.extra?.size]) {
    const size = typeof candidate === "string" ? candidate.trim().toLowerCase() : "";
    if (Object.values(ASPECT_RATIO_TO_OPENAI_SIZE).includes(size)) return size;
  }
  const aspect = resolveAspectRatio(request, options);
  if (aspect && ASPECT_RATIO_TO_OPENAI_SIZE[aspect]) {
    return ASPECT_RATIO_TO_OPENAI_SIZE[aspect];
  }
  if (request.params?.width && request.params?.height) {
    const fallbackRatio = nearestAspectRatio(request.params.width, request.params.height);
    return ASPECT_RATIO_TO_OPENAI_SIZE[fallbackRatio];
  }
  return undefined;
}

function resolveStringParam(
  primary: string | undefined,
  reqExtra: Record<string, unknown> | undefined,
  optExtra: Readonly<Record<string, unknown>> | undefined,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = reqExtra?.[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  if (primary?.trim()) {
    return primary.trim();
  }
  for (const key of keys) {
    const val = optExtra?.[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

function classifyHttpError(status: number): OpenRouterImageError {
  if (status === 402) {
    return new OpenRouterImageError({ code: "insufficient_credits", status, retryable: false });
  }
  if (status === 429) {
    return new OpenRouterImageError({ code: "rate_limit", status, retryable: true });
  }
  if (status >= 500) {
    return new OpenRouterImageError({ code: "server_error", status, retryable: true });
  }
  if (status === 401 || status === 403) {
    return new OpenRouterImageError({ code: "auth_error", status, retryable: false });
  }
  return new OpenRouterImageError({ code: "bad_request", status, retryable: false });
}

function extractUsageMeta(
  usage: OpenRouterUsage | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (!usage || typeof usage !== "object") {
    return undefined;
  }
  const cost =
    typeof usage.cost === "number" && Number.isFinite(usage.cost) ? usage.cost : undefined;
  if (cost === undefined) {
    return undefined;
  }
  return { cost, usage };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function supportedComplexity(model: string, value: string | undefined): string | undefined {
  const name = model.toLowerCase();
  if (!name.startsWith("openai/") || value === "auto") return undefined;
  // GPT Image 2.6 uses upstream's default when omitted; "auto" is not a provider value.
  if (
    /^openai\/gpt-image-2\.6(?:[.-]|$)/.test(name) &&
    value !== "low" &&
    value !== "medium" &&
    value !== "high"
  ) {
    return undefined;
  }
  return value;
}

function resolveOptions(
  options: OpenRouterImageGeneratorOptions,
  model: string,
  params?: ImageParams,
): ImageExecutionOptions {
  const request = { params };
  const name = model.toLowerCase();
  const openAI = name.startsWith("openai/");
  const gemini = name.startsWith("google/gemini-");
  const modernOpenAI = /^openai\/gpt-image-2(?:[.-]|$)/.test(name);
  const extendedGemini = /^google\/gemini-(?:nano-banana-|3\.1-)/.test(name);
  const extra = params?.extra;
  const rawQuality = gemini
    ? undefined
    : resolveStringParam(options.quality, extra, options.extra, "quality");
  const quality = rawQuality === "x-high" ? "xhigh" : rawQuality;
  const fromProvider = (value: unknown) => record(record(record(value).options).openai);
  const complexity = openAI
    ? resolveStringParam(
        undefined,
        { ...fromProvider(extra?.provider), ...extra },
        { ...fromProvider(options.extra?.provider), ...options.extra },
        "complexity",
      )
    : undefined;
  const supported: readonly string[] = modernOpenAI
    ? MODERN_OPENAI_RATIOS
    : extendedGemini
      ? EXTENDED_GEMINI_RATIOS
      : SUPPORTED_ASPECT_RATIOS;
  const useAspectRatio = !openAI || modernOpenAI;
  const requestedRatio = useAspectRatio
    ? resolveAspectRatio(request, options, supported)
    : undefined;
  const aspectRatio =
    requestedRatio && (supported.includes(requestedRatio) || (!openAI && !gemini))
      ? requestedRatio
      : undefined;
  const ratio = /^(\d+):(\d+)$/.exec(aspectRatio ?? "");
  let estimatedDimensions: ImageExecutionOptions["estimatedDimensions"];
  if (modernOpenAI && ratio) {
    const w = Number(ratio[1]);
    const h = Number(ratio[2]);
    const edge = w === h ? 1024 : 1536;
    estimatedDimensions = {
      width: Math.round((edge * w) / Math.max(w, h) / 16) * 16,
      height: Math.round((edge * h) / Math.max(w, h) / 16) * 16,
    };
  }
  return {
    size: useAspectRatio ? undefined : resolveOpenAISize(request, options),
    aspectRatio,
    resolution: openAI
      ? undefined
      : resolveStringParam(options.resolution, extra, options.extra, "resolution", "imageSize"),
    quality,
    complexity: supportedComplexity(model, complexity ?? params?.defaultComplexity),
    estimatedDimensions,
  };
}

async function buildPayload(
  options: OpenRouterImageGeneratorOptions,
  model: string,
  request: ImageRequest,
): Promise<Record<string, unknown>> {
  const mergedExtra: Record<string, unknown> = {
    ...options.extra,
    ...request.params?.extra,
  };
  const {
    quality,
    resolution,
    size,
    aspectRatio,
    complexity: requestedComplexity,
  } = request.execution ?? resolveOptions(options, model, request.params);
  const complexity = supportedComplexity(model, requestedComplexity);
  for (const key of [
    "size",
    "aspectRatio",
    "aspect_ratio",
    "resolution",
    "imageSize",
    "quality",
    "complexity",
    "referer",
    "title",
    "input_references",
  ]) {
    delete mergedExtra[key];
  }
  const provider = record(mergedExtra.provider);
  const providerOptions = { ...record(provider.options) };
  const gemini = model.toLowerCase().startsWith("google/gemini-");
  if (gemini) {
    for (const [slug, settings] of Object.entries(providerOptions)) {
      const { quality: _quality, complexity: _complexity, ...remaining } = record(settings);
      if (Object.keys(remaining).length > 0) providerOptions[slug] = remaining;
      else delete providerOptions[slug];
    }
  }
  const { complexity: _existing, ...openAIOptions } = record(providerOptions.openai);
  delete providerOptions.openai;
  const resolvedOpenAIOptions =
    complexity && !gemini ? { ...openAIOptions, complexity } : openAIOptions;
  if (Object.keys(resolvedOpenAIOptions).length > 0) {
    mergedExtra.provider = {
      ...provider,
      options: { ...providerOptions, openai: resolvedOpenAIOptions },
    };
  } else if (mergedExtra.provider !== undefined) {
    mergedExtra.provider = { ...provider, options: providerOptions };
  }

  const inputReferences: string[] = [];
  for (const reference of request.references ?? []) {
    inputReferences.push(await resolveReferenceDataUrl(reference, options.assets));
  }
  if (request.mask) {
    inputReferences.push(await resolveReferenceDataUrl(request.mask, options.assets));
  }

  const payload: Record<string, unknown> = {
    ...mergedExtra,
    model,
    prompt: request.prompt,
  };

  if (inputReferences.length > 0) {
    payload.input_references = inputReferences.map((url) => ({
      type: "image_url",
      image_url: { url },
    }));
  }

  if (size) payload.size = size;
  if (aspectRatio) payload.aspect_ratio = aspectRatio;
  if (resolution) payload.resolution = resolution;
  if (quality && !gemini) payload.quality = quality;

  return payload;
}

export function createOpenRouterImageGenerator(
  options: OpenRouterImageGeneratorOptions,
): ImageGenerator {
  const adapterId = options.id ?? "openrouter-image";
  const model = options.model?.trim() || DEFAULT_OPENROUTER_IMAGE_MODEL;
  const endpoint = (options.baseURL?.trim() || DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 180_000;
  const jobs = new Map<string, JobResult>();
  const jobStore = options.jobs;

  const referer = resolveStringParam(options.referer, undefined, options.extra, "referer");
  const title =
    resolveStringParam(options.title, undefined, options.extra, "title") ??
    DEFAULT_OPENROUTER_TITLE;

  const capabilities = new Set<ImageCap>([
    ImageCap.TextToImage,
    ImageCap.ReferenceImages,
    ImageCap.MultiReference,
    ImageCap.Edit,
  ]);

  async function postJson(
    url: string,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; text: string }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
      "X-Title": title,
      ...(referer ? { "HTTP-Referer": referer } : {}),
    };
    const body = JSON.stringify(payload);

    if (options.http) {
      const http = options.http;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const response = await Promise.race([
          http.request({ method: "POST", url, headers, body }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(
                new OpenRouterImageError({
                  code: "timeout",
                  retryable: true,
                  detail: `${timeoutMs}ms`,
                }),
              );
            }, timeoutMs);
          }),
        ]);
        return { status: response.status, text: response.body };
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    }

    if (options.fetch) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await options.fetch(url, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
        });
        return { status: response.status, text: await response.text() };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new OpenRouterImageError({
            code: "timeout",
            retryable: true,
            detail: `${timeoutMs}ms`,
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }

    throw new OpenRouterImageError({
      code: "transport_error",
      retryable: false,
      detail: "http_client_or_audited_fetch_required",
    });
  }

  async function downloadImageUrl(
    imageUrl: string,
    fallbackMime: string | undefined,
  ): Promise<{ mime: string; base64: string }> {
    const dataUrl = parseDataUrl(imageUrl);
    if (dataUrl) {
      return dataUrl;
    }

    if (options.http) {
      const response = await options.http.request({ method: "GET", url: imageUrl });
      if (response.status < 200 || response.status >= 300) {
        throw new OpenRouterImageError({
          code: response.status >= 500 ? "server_error" : "bad_request",
          status: response.status,
          retryable: response.status >= 500,
          detail: `image_download_failed:${response.status}`,
        });
      }
      const headerMime =
        response.headers["content-type"] ?? response.headers["Content-Type"] ?? fallbackMime;
      return {
        mime: headerMime?.split(";")[0]?.trim() || "image/png",
        base64: Buffer.from(response.body, "latin1").toString("base64"),
      };
    }

    if (options.fetch) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await options.fetch(imageUrl, {
          method: "GET",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new OpenRouterImageError({
            code: response.status >= 500 ? "server_error" : "bad_request",
            status: response.status,
            retryable: response.status >= 500,
            detail: `image_download_failed:${response.status}`,
          });
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
        return {
          mime: contentType || fallbackMime || "image/png",
          base64: buffer.toString("base64"),
        };
      } catch (error) {
        if (error instanceof OpenRouterImageError) {
          throw error;
        }
        if (error instanceof Error && error.name === "AbortError") {
          throw new OpenRouterImageError({
            code: "timeout",
            retryable: true,
            detail: `${timeoutMs}ms`,
          });
        }
        throw new OpenRouterImageError({
          code: "transport_error",
          retryable: true,
          detail: "request_failed",
        });
      } finally {
        clearTimeout(timer);
      }
    }

    throw new OpenRouterImageError({
      code: "transport_error",
      retryable: false,
      detail: "http_client_or_audited_fetch_required",
    });
  }

  async function executeGenerate(request: ImageRequest): Promise<{
    readonly images: readonly GeneratedImage[];
    readonly assets: readonly AssetInfo[];
    readonly meta?: Readonly<Record<string, unknown>>;
  }> {
    const payload = await buildPayload(options, model, request);
    const url = `${endpoint}/images`;

    let status: number;
    let text: string;
    try {
      ({ status, text } = await postJson(url, payload));
    } catch (error) {
      if (error instanceof OpenRouterImageError) {
        throw error;
      }
      throw new OpenRouterImageError({
        code: "transport_error",
        retryable: true,
        detail: "request_failed",
      });
    }

    let body: OpenRouterResponseBody | undefined;
    try {
      body = text ? (JSON.parse(text) as OpenRouterResponseBody) : undefined;
    } catch {
      body = { message: text };
    }

    if (status < 200 || status >= 300) {
      throw classifyHttpError(status);
    }

    if (body?.error && !body.data?.length) {
      const errorStatus = typeof body.error.code === "number" ? body.error.code : status;
      throw classifyHttpError(errorStatus);
    }

    const meta = extractUsageMeta(body?.usage);
    const images: GeneratedImage[] = [];
    for (const item of body?.data ?? []) {
      const declaredMime = item.media_type ?? item.mime_type;
      if (item.b64_json) {
        const parsed = parseDataUrl(item.b64_json);
        const mime = parsed?.mime ?? declaredMime ?? "image/png";
        const base64 = (parsed?.base64 ?? item.b64_json).replace(/\s+/g, "");
        if (base64) {
          images.push(meta ? { mime, base64, meta } : { mime, base64 });
        }
        continue;
      }
      if (item.url) {
        const downloaded = await downloadImageUrl(item.url, declaredMime);
        images.push(meta ? { ...downloaded, meta } : downloaded);
      }
    }

    if (images.length === 0) {
      throw new OpenRouterImageError({
        code: "empty_response",
        retryable: true,
        detail: "no_image_data",
      });
    }

    const storedAssets: AssetInfo[] = [];
    if (options.assets) {
      for (const image of images) {
        const bytes = Buffer.from(image.base64, "base64");
        storedAssets.push(await options.assets.put(bytes, image.mime));
      }
    }
    return { images, assets: storedAssets, meta };
  }

  async function generate(request: ImageRequest): Promise<readonly GeneratedImage[]> {
    const result = await executeGenerate(request);
    return result.images;
  }

  return {
    id: adapterId,
    label: options.label,
    model,
    capabilities,
    dataLeavesDevice: true,
    dataClasses: DATA_CLASSES,
    maxReferences: model.toLowerCase().startsWith("google/gemini-") ? 14 : 16,
    resolveOptions: (params) => resolveOptions(options, model, params),

    generate,

    async submit(request: ImageRequest): Promise<JobRef> {
      const store = jobStore;
      const job: JobRef = store
        ? {
            id: (
              await store.create("image_generate", {
                model,
                tier: request.tier,
                references: (request.references ?? []).length,
              })
            ).id,
            adapterId,
          }
        : { id: randomUUID(), adapterId };

      const complete = async (): Promise<void> => {
        try {
          const { images, assets, meta } = await executeGenerate(request);
          const refs: ImageRef[] =
            assets.length > 0
              ? assets.map((asset) => ({
                  id: asset.id,
                  kind: "reference" as const,
                  uri: asset.url,
                }))
              : images.map((image) => ({
                  id: randomUUID(),
                  kind: "reference" as const,
                  uri: `data:${image.mime};base64,${image.base64}`,
                }));
          const result: JobResult = meta
            ? { status: "succeeded", images: refs, meta }
            : { status: "succeeded", images: refs };
          if (!store || assets.length === 0) jobs.set(job.id, result);
          if (store) {
            // Without an asset store, the inline image is available only to this runtime.
            await store.update(job.id, {
              status: "succeeded",
              result: assets.length > 0 ? result : { ...result, images: [] },
            });
          }
        } catch (error) {
          const result = imageJobFailure(error);
          if (store) {
            jobs.delete(job.id);
            await store.update(job.id, { status: "failed", result }).catch(() => undefined);
          } else {
            jobs.set(job.id, result);
          }
        }
      };

      if (store) {
        await store.update(job.id, { status: "running" });
        void complete();
      } else {
        await complete();
      }
      return job;
    },

    async poll(job: JobRef): Promise<JobResult> {
      const inMemory = jobs.get(job.id);
      if (inMemory) return inMemory;
      const store = jobStore;
      if (store) {
        const record = await store.get(job.id);
        if (!record) {
          return { status: "failed", error: "job_not_found" };
        }
        if (record.status === "succeeded" || record.status === "failed") {
          return readImageJobResult(record.result as JobResult | undefined);
        }
        return { status: "pending" };
      }
      return { status: "failed", error: "job_not_found" };
    },
  };
}
