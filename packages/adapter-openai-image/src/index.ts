import { randomUUID } from "node:crypto";
import {
  type AssetInfo,
  type AssetStore,
  type DataClass,
  type GeneratedImage,
  type HttpClient,
  ImageCap,
  ImageGenerationError,
  type ImageGenerator,
  type ImageRef,
  type ImageRequest,
  imageHttpErrorCode,
  imageJobFailure,
  type JobRef,
  type JobResult,
  type JobStore,
  readImageJobResult,
} from "@freestyle/core";

export const DEFAULT_OPENAI_IMAGE_MODEL = "gpt-image-2.6-sunburst";

export type ImageRequestMode = "generations" | "edits";

export type OpenAIImageComplexity = "low" | "medium" | "high" | "auto";

export interface OpenAIImageGeneratorOptions {
  readonly id?: string;
  readonly label?: string;
  readonly baseURL: string;
  readonly model?: string;
  readonly apiKey: string;
  readonly mode?: ImageRequestMode;
  readonly referenceField?: string;
  readonly size?: string;
  readonly quality?: string;
  readonly complexity?: OpenAIImageComplexity;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly http?: HttpClient;
  readonly assets?: AssetStore;
  readonly jobs?: JobStore;
}

interface ImageResponseItem {
  readonly b64_json?: string;
  readonly url?: string;
  readonly mime_type?: string;
}

interface ImageResponseBody {
  readonly data?: readonly ImageResponseItem[];
  readonly output_format?: string;
  readonly error?: { readonly message?: string } | string;
  readonly message?: string;
}

export const DATA_CLASSES: ReadonlySet<DataClass> = new Set([
  "photos",
  "body_metrics",
  "foot_metrics",
  "head_face_metrics",
  "purchase_history",
  "product_images",
]);

const ASPECT_RATIO_TO_GPT_SIZE: Record<string, string> = {
  "1:1": "1024x1024",
  "2:3": "1024x1536",
  "3:4": "1024x1536",
  "4:5": "1024x1536",
  "9:16": "1024x1536",
  "3:2": "1536x1024",
  "4:3": "1536x1024",
  "5:4": "1536x1024",
  "16:9": "1536x1024",
};

const RESERVED_EDIT_KEYS = new Set([
  "model",
  "prompt",
  "size",
  "quality",
  "complexity",
  "aspectRatio",
  "image",
  "image[]",
  "mask",
]);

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

function mimeToExt(mime: string): string {
  const normalized = mime.toLowerCase();
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return "jpg";
  }
  if (normalized === "image/webp") {
    return "webp";
  }
  if (normalized === "image/gif") {
    return "gif";
  }
  return "png";
}

function outputFormatToMime(format: unknown): string {
  if (typeof format !== "string") {
    return "image/png";
  }
  const normalized = format.trim().toLowerCase();
  if (normalized === "jpeg" || normalized === "jpg") {
    return "image/jpeg";
  }
  if (normalized === "webp") {
    return "image/webp";
  }
  return "image/png";
}

async function resolveReferenceBytes(
  reference: ImageRef,
  assets: AssetStore | undefined,
): Promise<{ mime: string; bytes: Uint8Array }> {
  const data = parseDataUrl(reference.uri);
  if (data) {
    return { mime: data.mime, bytes: Buffer.from(data.base64, "base64") };
  }
  if (assets) {
    const assetId = extractAssetId(reference.uri);
    if (assetId) {
      const stored = await assets.get(assetId);
      if (stored) {
        return { mime: stored.info.mime, bytes: stored.bytes };
      }
    }
  }
  throw new Error(`image_reference_unsupported:${reference.id}`);
}

function requestSize(
  request: Pick<ImageRequest, "params">,
  options: OpenAIImageGeneratorOptions,
  model: string,
): string | undefined {
  const extra = request.params?.extra;
  const configured = [
    extra?.size,
    extra?.aspectRatio,
    options.extra?.size,
    options.extra?.aspectRatio,
    options.size,
  ]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0)
    ?.trim()
    .toLowerCase();
  const custom = /^gpt-image-2(?:$|[.-])/i.test(model);
  const ratio = /^(\d+)[:x](\d+)$/.exec(configured ?? "");
  const source = request.params?.width && request.params.height ? request.params : undefined;
  const width = source?.width ?? Number(ratio?.[1]);
  const height = source?.height ?? Number(ratio?.[2]);
  if (!width || !height) return configured === "auto" ? configured : undefined;

  if (!custom) {
    if (!model.startsWith("gpt-image-") && !model.startsWith("chatgpt-image-")) {
      return request.params?.width && request.params?.height
        ? `${width}x${height}`
        : (ASPECT_RATIO_TO_GPT_SIZE[configured ?? ""] ?? configured);
    }
    const target = width / height;
    return ["1024x1024", "1024x1536", "1536x1024"].reduce((best, candidate) => {
      const distance = (size: string) => {
        const [w, h] = size.split("x");
        return Math.abs(Math.log(Number(w) / Number(h) / target));
      };
      return distance(candidate) < distance(best) ? candidate : best;
    });
  }

  const target = width / height;
  if (target < 1 / 3 || target > 3) return "auto";
  const explicitPixels = /^\d+x\d+$/.test(configured ?? "")
    ? Number(ratio?.[1]) * Number(ratio?.[2])
    : 0;
  const desiredPixels =
    explicitPixels || (width < 64 && height < 64 ? 1024 * 1024 : width * height);
  const commonRatio = Object.keys(ASPECT_RATIO_TO_GPT_SIZE).some((aspect) => {
    const [w, h] = aspect.split(":");
    return Math.abs(target - Number(w) / Number(h)) < 1e-6;
  });
  let closest: { size: string; ratioError: number; areaError: number } | undefined;
  for (let w = 16; w <= 3840; w += 16) {
    const h = Math.round(w / target / 16) * 16;
    const area = w * h;
    if (h > 3840 || area < 655_360 || area > 8_294_400 || w / h < 1 / 3 || w / h > 3) continue;
    const ratioError = Math.max(0, Math.abs(Math.log(w / h / target)) - (commonRatio ? 0 : 0.005));
    const areaError = Math.abs(Math.log(area / desiredPixels));
    if (
      !closest ||
      ratioError < closest.ratioError ||
      (ratioError === closest.ratioError && areaError < closest.areaError)
    ) {
      closest = { size: `${w}x${h}`, ratioError, areaError };
    }
  }
  return closest?.size ?? "auto";
}

function requestQuality(
  request: Pick<ImageRequest, "params">,
  options: OpenAIImageGeneratorOptions,
): string | undefined {
  const reqQuality = request.params?.extra?.quality;
  if (typeof reqQuality === "string" && reqQuality.trim()) {
    return reqQuality.trim();
  }
  const optExtraQuality = options.extra?.quality;
  if (typeof optExtraQuality === "string" && optExtraQuality.trim()) {
    return optExtraQuality.trim();
  }
  return options.quality?.trim() || undefined;
}

function requestComplexity(
  request: Pick<ImageRequest, "params">,
  options: OpenAIImageGeneratorOptions,
): string | undefined {
  const reqComplexity = request.params?.extra?.complexity;
  if (typeof reqComplexity === "string" && reqComplexity.trim()) {
    return reqComplexity.trim();
  }
  if (typeof options.complexity === "string" && options.complexity.trim()) {
    return options.complexity.trim();
  }
  const optExtraComplexity = options.extra?.complexity;
  if (typeof optExtraComplexity === "string" && optExtraComplexity.trim()) {
    return optExtraComplexity.trim();
  }
  return undefined;
}

function buildJsonBody(
  model: string,
  options: OpenAIImageGeneratorOptions,
  request: ImageRequest,
): Record<string, unknown> {
  const references = request.references ?? [];
  const body: Record<string, unknown> = {
    ...options.extra,
    ...request.params?.extra,
    model,
    prompt: request.prompt,
    n: 1,
  };
  const { size, quality, complexity } = request.execution ?? {};
  if (size) {
    body.size = size;
  } else {
    delete body.size;
  }
  delete body.aspectRatio;
  if (quality) {
    body.quality = quality;
  } else {
    delete body.quality;
  }
  if (complexity) {
    body.complexity = complexity;
  } else {
    delete body.complexity;
  }
  if (references.length > 0) {
    const images = references.map((reference) => reference.uri);
    body[options.referenceField ?? "image"] = images.length === 1 ? images[0] : images;
  }
  return body;
}

async function buildEditsBody(
  model: string,
  options: OpenAIImageGeneratorOptions,
  request: ImageRequest,
): Promise<FormData> {
  const form = new FormData();
  form.append("model", model);
  form.append("prompt", request.prompt);
  const { size, quality, complexity } = request.execution ?? {};
  if (size) {
    form.append("size", size);
  }
  if (quality) {
    form.append("quality", quality);
  }
  if (complexity) {
    form.append("complexity", complexity);
  }
  for (const [key, value] of Object.entries({
    ...options.extra,
    ...request.params?.extra,
  })) {
    if (value === undefined || value === null || RESERVED_EDIT_KEYS.has(key)) {
      continue;
    }
    form.append(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  const references = request.references ?? [];
  for (let index = 0; index < references.length; index += 1) {
    const reference = references[index];
    if (!reference) {
      continue;
    }
    const { mime, bytes } = await resolveReferenceBytes(reference, options.assets);
    form.append(
      "image[]",
      new Blob([Buffer.from(bytes)], { type: mime }),
      `reference-${index + 1}.${mimeToExt(mime)}`,
    );
  }
  if (request.mask) {
    const mask = await resolveReferenceBytes(request.mask, options.assets);
    form.append(
      "mask",
      new Blob([Buffer.from(mask.bytes)], { type: mask.mime }),
      `mask.${mimeToExt(mask.mime)}`,
    );
  }
  return form;
}

export function createOpenAIImageGenerator(options: OpenAIImageGeneratorOptions): ImageGenerator {
  const adapterId = options.id ?? "openai-image";
  const configuredModel = options.model?.trim();
  const model =
    configuredModel === "gpt-image-1" && new URL(options.baseURL).hostname === "api.openai.com"
      ? DEFAULT_OPENAI_IMAGE_MODEL
      : configuredModel || DEFAULT_OPENAI_IMAGE_MODEL;
  const mode = options.mode ?? "generations";
  const timeoutMs = options.timeoutMs ?? 180_000;
  const jobs = new Map<string, JobResult>();
  const jobStore = options.jobs;
  const endpoint = options.baseURL.replace(/\/+$/, "");

  const capabilities = new Set<ImageCap>([
    ImageCap.TextToImage,
    ImageCap.ReferenceImages,
    ImageCap.MultiReference,
    ...(mode === "edits" ? [ImageCap.Edit] : []),
  ]);

  function requireFetch(): typeof fetch {
    if (!options.fetch) {
      throw new Error("image_generation_transport_required");
    }
    return options.fetch;
  }

  async function downloadImage(url: string, signal: AbortSignal): Promise<GeneratedImage> {
    const fetchImpl = requireFetch();
    const response = await fetchImpl(url, { signal });
    if (!response.ok) {
      throw new ImageGenerationError(
        "image_download_failed",
        response.status,
        response.status >= 500,
      );
    }
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
    const bytes = Buffer.from(await response.arrayBuffer());
    return { mime, base64: bytes.toString("base64") };
  }

  async function sendRequest(
    url: string,
    request: ImageRequest,
    signal: AbortSignal,
  ): Promise<{ status: number; text: string }> {
    if (mode === "generations" && options.http && !options.fetch) {
      const response = await Promise.race([
        options.http.request({
          method: "POST",
          url,
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildJsonBody(model, options, request)),
        }),
        new Promise<never>((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
        }),
      ]);
      return { status: response.status, text: response.body };
    }

    const fetchImpl = requireFetch();
    const response = await fetchImpl(url, {
      method: "POST",
      headers:
        mode === "edits"
          ? { Authorization: `Bearer ${options.apiKey}` }
          : {
              Authorization: `Bearer ${options.apiKey}`,
              "Content-Type": "application/json",
            },
      body:
        mode === "edits"
          ? await buildEditsBody(model, options, request)
          : JSON.stringify(buildJsonBody(model, options, request)),
      signal,
    });
    return { status: response.status, text: await response.text() };
  }

  function resolveOptions(params?: ImageRequest["params"]) {
    const request = { params };
    const rawQuality = requestQuality(request, options);
    const quality = rawQuality === "x-high" ? "xhigh" : rawQuality;
    const complexity = requestComplexity(request, options);
    return {
      size: requestSize(request, options, model),
      quality:
        /^(?:xhigh|max)$/.test(quality ?? "") && /^gpt-image-1(?:[.-]|$)/.test(model)
          ? "high"
          : quality,
      complexity:
        model.startsWith("gpt-image-2.") && complexity === "auto" ? undefined : complexity,
    };
  }

  async function executeGenerate(request: ImageRequest): Promise<{
    readonly images: readonly GeneratedImage[];
    readonly assets: readonly AssetInfo[];
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${endpoint}/images/${mode}`;

    try {
      const { status, text } = await sendRequest(
        url,
        { ...request, execution: request.execution ?? resolveOptions(request.params) },
        controller.signal,
      );
      let body: ImageResponseBody | undefined;
      try {
        body = text ? (JSON.parse(text) as ImageResponseBody) : undefined;
      } catch {
        body = { message: text };
      }

      if (status < 200 || status >= 300 || body?.error) {
        const code = imageHttpErrorCode(status);
        throw new ImageGenerationError(code, status, status === 429 || status >= 500);
      }

      const fallbackMime = outputFormatToMime(
        body?.output_format ?? request.params?.extra?.output_format ?? options.extra?.output_format,
      );
      const images: GeneratedImage[] = [];
      for (const item of body?.data ?? []) {
        if (item.b64_json) {
          images.push({
            mime: item.mime_type?.trim() || fallbackMime,
            base64: stripDataUrl(item.b64_json),
          });
        } else if (item.url) {
          images.push(await downloadImage(item.url, controller.signal));
        }
      }
      if (images.length === 0) {
        throw new ImageGenerationError("image_generation_empty", undefined, true);
      }

      const storedAssets: AssetInfo[] = [];
      if (options.assets) {
        for (const image of images) {
          const bytes = Buffer.from(image.base64, "base64");
          storedAssets.push(await options.assets.put(bytes, image.mime));
        }
      }
      return { images, assets: storedAssets };
    } catch (error) {
      if (error instanceof ImageGenerationError) throw error;
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new ImageGenerationError("image_generation_timeout", undefined, true);
      }
      throw new ImageGenerationError("transport_error", undefined, true);
    } finally {
      clearTimeout(timer);
    }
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
    maxReferences: model.startsWith("gpt-image-") ? 16 : undefined,
    resolveOptions,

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
