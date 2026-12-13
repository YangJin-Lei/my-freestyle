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

export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_GEMINI_IMAGE_MODEL = "gemini-2.5-flash-image";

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
export type GeminiAspectRatio = (typeof SUPPORTED_ASPECT_RATIOS)[number];

export const DATA_CLASSES: ReadonlySet<DataClass> = new Set([
  "photos",
  "body_metrics",
  "foot_metrics",
  "head_face_metrics",
  "purchase_history",
  "product_images",
]);

export interface GeminiImageGeneratorOptions {
  readonly id?: string;
  readonly label?: string;
  readonly baseURL?: string;
  readonly model?: string;
  readonly apiKey: string;
  readonly aspectRatio?: string;
  readonly size?: string;
  readonly imageSize?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly http?: HttpClient;
  readonly assets?: AssetStore;
  readonly jobs?: JobStore;
}

export type GeminiErrorCode =
  | "rate_limit"
  | "server_error"
  | "auth_error"
  | "bad_request"
  | "safety_blocked"
  | "recitation_blocked"
  | "empty_response"
  | "timeout"
  | "transport_error"
  | "invalid_reference";

export interface GeminiImageErrorInit {
  readonly code: GeminiErrorCode;
  readonly status?: number;
  readonly finishReason?: string;
  readonly blockReason?: string;
  readonly retryable: boolean;
  readonly detail?: string;
}

/**
 * Gemini 图像生成/编辑的结构化可诊断错误。
 * 保留错误分类、HTTP 状态、拦截原因与可重试标记，并脱敏秘钥与图像载荷。
 */
export class GeminiImageError extends Error {
  readonly code: GeminiErrorCode;
  readonly status?: number;
  readonly finishReason?: string;
  readonly blockReason?: string;
  readonly retryable: boolean;
  readonly detail?: string;

  constructor(init: GeminiImageErrorInit) {
    const suffix = [
      init.status !== undefined ? String(init.status) : undefined,
      init.blockReason,
      init.finishReason,
      init.detail,
    ]
      .filter(Boolean)
      .join(":");
    super(suffix ? `gemini_image_error:${init.code}:${suffix}` : `gemini_image_error:${init.code}`);
    this.name = "GeminiImageError";
    this.code = init.code;
    this.status = init.status;
    this.finishReason = init.finishReason;
    this.blockReason = init.blockReason;
    this.retryable = init.retryable;
    this.detail = init.detail;
  }
}

interface InlineDataPart {
  readonly mimeType?: string;
  readonly data?: string;
  readonly mime_type?: string;
}

interface GeminiPart {
  readonly text?: string;
  readonly inlineData?: InlineDataPart;
  readonly inline_data?: InlineDataPart;
}

interface GeminiCandidate {
  readonly content?: {
    readonly parts?: readonly GeminiPart[];
  };
  readonly finishReason?: string;
  readonly finish_reason?: string;
  readonly finishMessage?: string;
}

interface GeminiResponseBody {
  readonly candidates?: readonly GeminiCandidate[];
  readonly promptFeedback?: {
    readonly blockReason?: string;
    readonly blockReasonMessage?: string;
  };
  readonly prompt_feedback?: {
    readonly block_reason?: string;
    readonly block_reason_message?: string;
  };
  readonly error?: {
    readonly code?: number;
    readonly message?: string;
    readonly status?: string;
  };
  readonly message?: string;
}

const SAFETY_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "IMAGE_PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "IMAGE_OTHER",
]);

const RECITATION_REASONS = new Set(["RECITATION", "IMAGE_RECITATION"]);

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

function stripDataUrl(value: string): string {
  const match = /^data:[^;]+;base64,(.*)$/s.exec(value);
  return (match?.[1] ?? value).replace(/\s+/g, "");
}

function extractAssetId(uri: string): string | undefined {
  const apiMatch = /^\/api\/assets\/([^/?#]+)$/.exec(uri);
  if (apiMatch?.[1]) {
    return apiMatch[1];
  }
  const schemeMatch = /^asset:(?:\/\/)?([^/?#]+)$/.exec(uri);
  return schemeMatch?.[1];
}

async function resolveReferenceInlineData(
  reference: ImageRef,
  assets: AssetStore | undefined,
): Promise<{ mimeType: string; data: string }> {
  const parsed = parseDataUrl(reference.uri);
  if (parsed) {
    return { mimeType: parsed.mime, data: parsed.base64 };
  }
  if (assets) {
    const assetId = extractAssetId(reference.uri);
    if (assetId) {
      const stored = await assets.get(assetId);
      if (stored) {
        return {
          mimeType: stored.info.mime,
          data: Buffer.from(stored.bytes).toString("base64"),
        };
      }
    }
  }
  throw new GeminiImageError({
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

function nearestAspectRatio(width: number, height: number): GeminiAspectRatio {
  const divisor = gcd(width, height);
  const reduced = `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
  if ((SUPPORTED_ASPECT_RATIOS as readonly string[]).includes(reduced)) {
    return reduced as GeminiAspectRatio;
  }
  const target = width / height;
  let best: GeminiAspectRatio = "1:1";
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
  options: GeminiImageGeneratorOptions,
): string | undefined {
  const reqExtra = request.params?.extra;
  if (typeof reqExtra?.aspectRatio === "string" && reqExtra.aspectRatio.trim()) {
    return reqExtra.aspectRatio.trim();
  }
  if (request.params?.width && request.params?.height) {
    return nearestAspectRatio(request.params.width, request.params.height);
  }
  if (typeof reqExtra?.size === "string") {
    const parsed = parseAspectOrSize(reqExtra.size);
    if (parsed) {
      return parsed;
    }
  }
  if (options.aspectRatio?.trim()) {
    return options.aspectRatio.trim();
  }
  if (typeof options.extra?.aspectRatio === "string" && options.extra.aspectRatio.trim()) {
    return options.extra.aspectRatio.trim();
  }
  return parseAspectOrSize(options.size);
}

function extractErrorDetail(
  body: GeminiResponseBody | undefined,
  apiKey: string,
): string | undefined {
  const raw = body?.error?.message ?? body?.message;
  return sanitizeDetail(raw, apiKey);
}

function classifyHttpError(
  status: number,
  body: GeminiResponseBody | undefined,
  apiKey: string,
): GeminiImageError {
  const detail = extractErrorDetail(body, apiKey) ?? "unknown";
  if (status === 429) {
    return new GeminiImageError({ code: "rate_limit", status, retryable: true, detail });
  }
  if (status >= 500 && status < 600) {
    return new GeminiImageError({ code: "server_error", status, retryable: true, detail });
  }
  if (status === 401 || status === 403) {
    return new GeminiImageError({ code: "auth_error", status, retryable: false, detail });
  }
  return new GeminiImageError({ code: "bad_request", status, retryable: false, detail });
}

function parseGeminiImages(
  body: GeminiResponseBody | undefined,
  apiKey: string,
): readonly GeneratedImage[] {
  const promptBlock = body?.promptFeedback?.blockReason ?? body?.prompt_feedback?.block_reason;
  const promptBlockMsg =
    body?.promptFeedback?.blockReasonMessage ?? body?.prompt_feedback?.block_reason_message;

  if (promptBlock) {
    const normalized = promptBlock.toUpperCase();
    throw new GeminiImageError({
      code: RECITATION_REASONS.has(normalized) ? "recitation_blocked" : "safety_blocked",
      blockReason: normalized,
      retryable: false,
      detail: sanitizeDetail(promptBlockMsg, apiKey),
    });
  }

  const images: GeneratedImage[] = [];
  const finishReasons: string[] = [];
  const textNotes: string[] = [];

  for (const candidate of body?.candidates ?? []) {
    const finish = candidate.finishReason ?? candidate.finish_reason;
    if (finish) {
      finishReasons.push(finish.toUpperCase());
    }
    for (const part of candidate.content?.parts ?? []) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data) {
        const base64 = stripDataUrl(inline.data);
        if (base64) {
          images.push({
            mime: inline.mimeType ?? inline.mime_type ?? "image/png",
            base64,
          });
        }
      } else if (part.text) {
        textNotes.push(part.text);
      }
    }
  }

  if (images.length > 0) {
    return images;
  }

  for (const reason of finishReasons) {
    if (RECITATION_REASONS.has(reason)) {
      throw new GeminiImageError({
        code: "recitation_blocked",
        finishReason: reason,
        retryable: false,
        detail: sanitizeDetail(textNotes.join(" "), apiKey),
      });
    }
    if (SAFETY_REASONS.has(reason)) {
      throw new GeminiImageError({
        code: "safety_blocked",
        finishReason: reason,
        retryable: false,
        detail: sanitizeDetail(textNotes.join(" "), apiKey),
      });
    }
  }

  throw new GeminiImageError({
    code: "empty_response",
    finishReason: finishReasons[0],
    retryable: true,
    detail: sanitizeDetail(textNotes.join(" ") || "no_image_parts", apiKey),
  });
}

async function buildPayload(
  options: GeminiImageGeneratorOptions,
  request: ImageRequest,
): Promise<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [{ text: request.prompt }];

  for (const reference of request.references ?? []) {
    const inlineData = await resolveReferenceInlineData(reference, options.assets);
    parts.push({ inlineData });
  }
  if (request.mask) {
    const maskData = await resolveReferenceInlineData(request.mask, options.assets);
    parts.push({ inlineData: maskData });
  }

  const mergedExtra: Record<string, unknown> = {
    ...options.extra,
    ...request.params?.extra,
  };
  const extraImageConfig =
    mergedExtra.imageConfig && typeof mergedExtra.imageConfig === "object"
      ? (mergedExtra.imageConfig as Record<string, unknown>)
      : undefined;
  const imageSize =
    typeof mergedExtra.imageSize === "string" ? mergedExtra.imageSize : options.imageSize;
  const aspectRatio = resolveAspectRatio(request, options);

  delete mergedExtra.aspectRatio;
  delete mergedExtra.size;
  delete mergedExtra.imageSize;
  delete mergedExtra.imageConfig;

  const imageConfig: Record<string, unknown> = {
    ...extraImageConfig,
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(imageSize ? { imageSize } : {}),
  };

  const generationConfig: Record<string, unknown> = {
    responseModalities: ["TEXT", "IMAGE"],
    ...mergedExtra,
    ...(request.params?.seed !== undefined ? { seed: request.params.seed } : {}),
    ...(Object.keys(imageConfig).length > 0 ? { imageConfig } : {}),
  };

  return {
    contents: [{ role: "user", parts }],
    generationConfig,
  };
}

export function createGeminiImageGenerator(options: GeminiImageGeneratorOptions): ImageGenerator {
  const adapterId = options.id ?? "gemini-image";
  const model = options.model?.trim() || DEFAULT_GEMINI_IMAGE_MODEL;
  const endpoint = (options.baseURL?.trim() || DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 180_000;
  const jobs = new Map<string, JobResult>();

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
      "Content-Type": "application/json",
      "x-goog-api-key": options.apiKey,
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
                new GeminiImageError({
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
          throw new GeminiImageError({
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

    throw new GeminiImageError({
      code: "transport_error",
      retryable: false,
      detail: "http_client_or_audited_fetch_required",
    });
  }

  async function executeGenerate(request: ImageRequest): Promise<{
    readonly images: readonly GeneratedImage[];
    readonly assets: readonly AssetInfo[];
  }> {
    const payload = await buildPayload(options, request);
    const url = `${endpoint}/models/${encodeURIComponent(model)}:generateContent`;

    let status: number;
    let text: string;
    try {
      ({ status, text } = await postJson(url, payload));
    } catch (error) {
      if (error instanceof GeminiImageError) {
        throw error;
      }
      throw new GeminiImageError({
        code: "transport_error",
        retryable: true,
        detail: sanitizeDetail(
          error instanceof Error ? error.message : String(error),
          options.apiKey,
        ),
      });
    }

    let body: GeminiResponseBody | undefined;
    try {
      body = text ? (JSON.parse(text) as GeminiResponseBody) : undefined;
    } catch {
      body = { message: text };
    }

    if (status < 200 || status >= 300) {
      throw classifyHttpError(status, body, options.apiKey);
    }

    if (body?.error) {
      throw classifyHttpError(body.error.code ?? status, body, options.apiKey);
    }

    const images = parseGeminiImages(body, options.apiKey);
    const storedAssets: AssetInfo[] = [];
    if (options.assets) {
      for (const image of images) {
        const bytes = Buffer.from(image.base64, "base64");
        storedAssets.push(await options.assets.put(bytes, image.mime));
      }
    }
    return { images, assets: storedAssets };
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
          const { images, assets } = await executeGenerate(request);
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
          const result: JobResult = { status: "succeeded", images: refs };
          if (store) {
            await store.update(job.id, { status: "succeeded", result });
          } else {
            jobs.set(job.id, result);
          }
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error);
          const result: JobResult = {
            status: "failed",
            error: sanitizeDetail(rawMessage, options.apiKey) ?? "gemini_image_error:unknown",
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
