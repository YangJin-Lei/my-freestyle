import { randomUUID } from "node:crypto";
import {
  type DataClass,
  type GeneratedImage,
  ImageCap,
  type ImageGenerator,
  type ImageRef,
  type ImageRequest,
  type JobRef,
  type JobResult,
  type JobStore,
} from "@freestyle/core";

export type ImageRequestMode = "generations" | "edits";

export interface OpenAIImageGeneratorOptions {
  readonly id?: string;
  readonly label?: string;
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey: string;
  readonly mode?: ImageRequestMode;
  readonly referenceField?: string;
  readonly size?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly jobs?: JobStore;
}

interface ImageResponseItem {
  readonly b64_json?: string;
  readonly url?: string;
}

interface ImageResponseBody {
  readonly data?: readonly ImageResponseItem[];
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

function parseDataUrl(uri: string): { mime: string; base64: string } | undefined {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(uri);
  if (!match) {
    return undefined;
  }
  return { mime: match[1] ?? "image/png", base64: match[2] ?? "" };
}

function errorMessage(body: unknown): string | undefined {
  if (typeof body === "string") {
    return body;
  }
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  const error = record.error;
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") {
      return message;
    }
  }
  const message = record.message;
  return typeof message === "string" ? message : undefined;
}

function requestSize(request: ImageRequest, fallback: string | undefined): string | undefined {
  const width = request.params?.width;
  const height = request.params?.height;
  if (width && height) {
    return `${width}x${height}`;
  }
  return fallback;
}

function buildJsonBody(
  options: OpenAIImageGeneratorOptions,
  request: ImageRequest,
): Record<string, unknown> {
  const references = request.references ?? [];
  const body: Record<string, unknown> = {
    ...options.extra,
    ...request.params?.extra,
    model: options.model,
    prompt: request.prompt,
    n: 1,
  };
  const size = requestSize(request, options.size);
  if (size) {
    body.size = size;
  }
  if (references.length > 0) {
    const images = references.map((reference) => reference.uri);
    body[options.referenceField ?? "image"] = images.length === 1 ? images[0] : images;
  }
  return body;
}

function buildEditsBody(options: OpenAIImageGeneratorOptions, request: ImageRequest): FormData {
  const form = new FormData();
  form.append("model", options.model);
  form.append("prompt", request.prompt);
  const size = requestSize(request, options.size);
  if (size) {
    form.append("size", size);
  }
  for (const [key, value] of Object.entries({
    ...options.extra,
    ...request.params?.extra,
  })) {
    if (value === undefined || value === null) {
      continue;
    }
    form.append(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  (request.references ?? []).forEach((reference, index) => {
    const data = parseDataUrl(reference.uri);
    if (!data) {
      throw new Error(`image_reference_unsupported:${reference.id}`);
    }
    const bytes = Buffer.from(data.base64, "base64");
    form.append("image[]", new Blob([bytes], { type: data.mime }), `reference-${index + 1}.png`);
  });
  const mask = request.mask ? parseDataUrl(request.mask.uri) : undefined;
  if (request.mask && mask) {
    const bytes = Buffer.from(mask.base64, "base64");
    form.append("mask", new Blob([bytes], { type: mask.mime }), "mask.png");
  }
  return form;
}

export function createOpenAIImageGenerator(options: OpenAIImageGeneratorOptions): ImageGenerator {
  const adapterId = options.id ?? "openai-image";
  const mode = options.mode ?? "generations";
  const fetchImpl = options.fetch ?? fetch;
  const jobs = new Map<string, JobResult>();
  const endpoint = options.baseURL.replace(/\/+$/, "");

  const capabilities = new Set<ImageCap>([
    ImageCap.TextToImage,
    ImageCap.ReferenceImages,
    ImageCap.MultiReference,
    ...(mode === "edits" ? [ImageCap.Edit] : []),
  ]);

  async function downloadImage(url: string, signal: AbortSignal): Promise<GeneratedImage> {
    const response = await fetchImpl(url, { signal });
    if (!response.ok) {
      throw new Error(`image_download_failed:${response.status}`);
    }
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
    const bytes = Buffer.from(await response.arrayBuffer());
    return { mime, base64: bytes.toString("base64") };
  }

  async function generate(request: ImageRequest): Promise<readonly GeneratedImage[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 180_000);
    const url = `${endpoint}/images/${mode}`;

    try {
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
            ? buildEditsBody(options, request)
            : JSON.stringify(buildJsonBody(options, request)),
        signal: controller.signal,
      });

      const text = await response.text();
      let body: ImageResponseBody | undefined;
      try {
        body = text ? (JSON.parse(text) as ImageResponseBody) : undefined;
      } catch {
        body = { message: text };
      }

      if (!response.ok) {
        throw new Error(
          `image_generation_failed:${response.status}:${errorMessage(body) ?? "unknown"}`,
        );
      }
      if (body?.error) {
        throw new Error(`image_generation_failed:${errorMessage(body) ?? "unknown"}`);
      }

      const images: GeneratedImage[] = [];
      for (const item of body?.data ?? []) {
        if (item.b64_json) {
          images.push({ mime: "image/png", base64: item.b64_json });
        } else if (item.url) {
          images.push(await downloadImage(item.url, controller.signal));
        }
      }
      if (images.length === 0) {
        throw new Error("image_generation_empty");
      }
      return images;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`image_generation_timeout:${options.timeoutMs ?? 180_000}`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    id: adapterId,
    label: options.label,
    model: options.model,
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
                model: options.model,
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
          const images = await generate(request);
          const refs: ImageRef[] = images.map((image) => ({
            id: randomUUID(),
            kind: "reference",
            uri: `data:${image.mime};base64,${image.base64}`,
          }));
          const result: JobResult = { status: "succeeded", images: refs };
          if (store) {
            await store.update(job.id, { status: "succeeded", result });
          } else {
            jobs.set(job.id, result);
          }
        } catch (error) {
          const result: JobResult = {
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
          };
          if (store) {
            await store.update(job.id, { status: "failed", result });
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
