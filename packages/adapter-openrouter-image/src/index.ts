import { randomUUID } from "node:crypto";
import {
  type AssetInfo,
  type AssetStore,
  type DataClass,
  type GeneratedImage,
  type HttpClient,
  ImageCap,
  type ImageGenerator,
  type ImageRef,
  type ImageRequest,
  type JobRef,
  type JobResult,
  type JobStore,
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
export class OpenRouterImageError extends Error {
  readonly code: OpenRouterErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly detail?: string;

  constructor(init: OpenRouterImageErrorInit) {
    const suffix = [init.status !== undefined ? String(init.status) : undefined, init.detail]
      .filter(Boolean)
      .join(":");
    super(
      suffix
        ? `openrouter_image_error:${init.code}:${suffix}`
        : `openrouter_image_error:${init.code}`,
    );
    this.name = "OpenRouterImageError";
    this.code = init.code;
    this.status = init.status;
    this.retryable = init.retryable;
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

function sanitizeDetail(text: string | undefined, apiKey: string): string | undefined {
  if (!text) {
    return undefined;
  }
  let cleaned = text.trim();
  if (!cleaned) {
    return undefined;
  }
  if (apiKey) {
    cleaned = cleaned.split(apiKey).join("[REDACTED]");
  }
  cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  cleaned = cleaned.replace(/sk-or-[A-Za-z0-9-]+/gi, "[REDACTED]");
  cleaned = cleaned.replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/g, "[IMAGE_DATA]");
  return cleaned.length > 300 ? `${cleaned.slice(0, 300)}...` : cleaned;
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
    detail: `reference:${reference.id}`,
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

function nearestAspectRatio(width: number, height: number): OpenRouterAspectRatio {
  const divisor = gcd(width, height);
  const reduced = `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
  if ((SUPPORTED_ASPECT_RATIOS as readonly string[]).includes(reduced)) {
    return reduced as OpenRouterAspectRatio;
  }
  const target = width / height;
  let best: OpenRouterAspectRatio = "1:1";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of SUPPORTED_ASPECT_RATIOS) {
    const [w, h] = candidate.split(":").map(Number);
    if (!w || !h) {
      continue;
    }
    const diff = Math.abs(w / h - target);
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
  request: ImageRequest,
  options: OpenRouterImageGeneratorOptions,
): string | undefined {
  const reqExtra = request.params?.extra;
  if (typeof reqExtra?.aspect_ratio === "string" && reqExtra.aspect_ratio.trim()) {
    return reqExtra.aspect_ratio.trim();
  }
  if (typeof reqExtra?.aspectRatio === "string" && reqExtra.aspectRatio.trim()) {
    return reqExtra.aspectRatio.trim();
  }
  if (request.params?.width && request.params?.height) {
    return nearestAspectRatio(request.params.width, request.params.height);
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
  request: ImageRequest,
  options: OpenRouterImageGeneratorOptions,
): string | undefined {
  const reqExtra = request.params?.extra;
  if (typeof reqExtra?.size === "string" && /^\d+x\d+$/i.test(reqExtra.size.trim())) {
    return reqExtra.size.trim().toLowerCase();
  }
  if (options.size && /^\d+x\d+$/i.test(options.size.trim())) {
    return options.size.trim().toLowerCase();
  }
  if (typeof options.extra?.size === "string" && /^\d+x\d+$/i.test(options.extra.size.trim())) {
    return options.extra.size.trim().toLowerCase();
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

function classifyHttpError(
  status: number,
  body: OpenRouterResponseBody | undefined,
  apiKey: string,
): OpenRouterImageError {
  const raw = body?.error?.message ?? body?.message;
  const detail = sanitizeDetail(raw, apiKey) ?? "unknown";
  if (status === 402) {
    return new OpenRouterImageError({
      code: "insufficient_credits",
      status,
      retryable: false,
      detail,
    });
  }
  if (status === 429) {
    return new OpenRouterImageError({ code: "rate_limit", status, retryable: true, detail });
  }
  if (status >= 500 && status < 600) {
    return new OpenRouterImageError({ code: "server_error", status, retryable: true, detail });
  }
  if (status === 401 || status === 403) {
    return new OpenRouterImageError({ code: "auth_error", status, retryable: false, detail });
  }
  return new OpenRouterImageError({ code: "bad_request", status, retryable: false, detail });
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

async function buildPayload(
  options: OpenRouterImageGeneratorOptions,
  model: string,
  request: ImageRequest,
): Promise<Record<string, unknown>> {
  const mergedExtra: Record<string, unknown> = {
    ...options.extra,
    ...request.params?.extra,
  };

  const quality = resolveStringParam(
    options.quality,
    request.params?.extra,
    options.extra,
    "quality",
  );
  const resolution = resolveStringParam(
    options.resolution,
    request.params?.extra,
    options.extra,
    "resolution",
    "imageSize",
  );

  // 清除由适配器显式路由的参数及头部配置字段，严禁出现 size 与 aspect_ratio/resolution 并存导致 OpenRouter 400
  for (const key of [
    "size",
    "aspectRatio",
    "aspect_ratio",
    "resolution",
    "imageSize",
    "quality",
    "referer",
    "title",
  ]) {
    delete mergedExtra[key];
  }

  const inputReferences: string[] = [];
  for (const reference of request.references ?? []) {
    inputReferences.push(await resolveReferenceDataUrl(reference, options.assets));
  }
  if (request.mask) {
    inputReferences.push(await resolveReferenceDataUrl(request.mask, options.assets));
  }

  const isOpenAIModel = model.toLowerCase().startsWith("openai/");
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

  if (isOpenAIModel) {
    const size = resolveOpenAISize(request, options);
    if (size) {
      payload.size = size;
    }
  } else {
    const aspectRatio = resolveAspectRatio(request, options);
    if (aspectRatio) {
      payload.aspect_ratio = aspectRatio;
    }
    if (resolution) {
      payload.resolution = resolution;
    }
  }

  if (quality) {
    payload.quality = quality;
  }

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
          detail: sanitizeDetail(
            error instanceof Error ? error.message : String(error),
            options.apiKey,
          ),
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
        detail: sanitizeDetail(
          error instanceof Error ? error.message : String(error),
          options.apiKey,
        ),
      });
    }

    let body: OpenRouterResponseBody | undefined;
    try {
      body = text ? (JSON.parse(text) as OpenRouterResponseBody) : undefined;
    } catch {
      body = { message: text };
    }

    if (status < 200 || status >= 300) {
      throw classifyHttpError(status, body, options.apiKey);
    }

    if (body?.error && !body.data?.length) {
      const errorStatus = typeof body.error.code === "number" ? body.error.code : status;
      throw classifyHttpError(errorStatus, body, options.apiKey);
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
        detail: sanitizeDetail(body?.message ?? "no_image_data", options.apiKey),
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

    generate,

    async submit(request: ImageRequest): Promise<JobRef> {
      const store = options.jobs;
      const job: JobRef = store
        ? {
            id: (
              await store.create("image_generate", {
                model,
                tier: request.tier,
                prompt: request.prompt,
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
          if (store) {
            await store.update(job.id, { status: "succeeded", result });
          } else {
            jobs.set(job.id, result);
          }
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error);
          const result: JobResult = {
            status: "failed",
            error: sanitizeDetail(rawMessage, options.apiKey) ?? "openrouter_image_error:unknown",
          };
          if (store) {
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
      const store = options.jobs;
      if (store) {
        const record = await store.get(job.id);
        if (!record) {
          return { status: "failed", error: "job_not_found" };
        }
        if (record.status === "succeeded" || record.status === "failed") {
          return (
            (record.result as JobResult | undefined) ?? {
              status: "failed",
              error: "job_result_missing",
            }
          );
        }
        return { status: "pending" };
      }
      return jobs.get(job.id) ?? { status: "failed", error: "job_not_found" };
    },
  };
}
