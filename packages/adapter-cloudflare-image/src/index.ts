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

export interface CloudflareImageGeneratorOptions {
  readonly id?: string;
  readonly label?: string;
  /** Workers AI 根地址，例如 https://api.cloudflare.com/client/v4/accounts/<id>/ai */
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey: string;
  readonly size?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly jobs?: JobStore;
}

export const DATA_CLASSES: ReadonlySet<DataClass> = new Set([
  "photos",
  "body_metrics",
  "foot_metrics",
  "head_face_metrics",
  "purchase_history",
  "product_images",
]);

const FALLBACK_MODEL = "@cf/black-forest-labs/flux-1-schnell";

class CloudflareRequestError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`image_generation_failed:${status}:${detail}`);
    this.name = "CloudflareRequestError";
  }
}

function isModelAccessDenied(error: unknown): boolean {
  return (
    error instanceof CloudflareRequestError &&
    (error.status === 403 || error.status === 404) &&
    /not allowed to access|model.*not found|no such model/i.test(error.detail)
  );
}

function friendlyMessage(error: CloudflareRequestError): string {
  if (error.status === 401) {
    return "生图失败：Cloudflare API Token 无效或没有 Workers AI 权限。";
  }
  if (error.status === 403) {
    return "生图失败：当前 Cloudflare 账户无权使用该生图模型，请确认已开通 Workers AI，或在「设置」中更换模型。";
  }
  if (error.status === 429) {
    return "生图失败：Cloudflare 免费额度已用完或请求过于频繁（HTTP 429），请稍后再试。";
  }
  return `生图失败：Cloudflare 返回 HTTP ${error.status}${error.detail ? `：${error.detail}` : ""}`;
}

function parseDataUrl(uri: string): { mime: string; base64: string } | undefined {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(uri);
  if (!match) {
    return undefined;
  }
  return { mime: match[1] ?? "image/png", base64: match[2] ?? "" };
}

function stripDataUrl(value: string): string {
  const match = /^data:[^;]+;base64,(.*)$/s.exec(value);
  return match?.[1] ?? value;
}

function errorMessage(body: unknown): string | undefined {
  if (typeof body === "string") {
    return body.trim() || undefined;
  }
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.errors)) {
    const messages = record.errors
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (item && typeof item === "object") {
          const message = (item as Record<string, unknown>).message;
          return typeof message === "string" ? message : undefined;
        }
        return undefined;
      })
      .filter((item): item is string => Boolean(item));
    if (messages.length > 0) {
      return messages.join("; ");
    }
  }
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

function requestSize(
  request: ImageRequest,
  fallback: string | undefined,
): { width: number; height: number } | undefined {
  const width = request.params?.width;
  const height = request.params?.height;
  const raw = width && height ? `${width}x${height}` : fallback;
  if (!raw) {
    return undefined;
  }
  const match = /^(\d+)x(\d+)$/.exec(raw.trim());
  if (!match) {
    return undefined;
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

function collectImages(value: unknown, output: { images: GeneratedImage[]; urls: string[] }): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectImages(item, output);
    }
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.b64_json === "string") {
    output.images.push({ mime: "image/png", base64: stripDataUrl(record.b64_json) });
  }
  if (typeof record.image === "string") {
    output.images.push({ mime: "image/png", base64: stripDataUrl(record.image) });
  }
  if (typeof record.url === "string") {
    output.urls.push(record.url);
  }
  for (const key of ["result", "images", "data"]) {
    if (record[key] !== undefined) {
      collectImages(record[key], output);
    }
  }
}

export function createCloudflareImageGenerator(
  options: CloudflareImageGeneratorOptions,
): ImageGenerator {
  const adapterId = options.id ?? "cloudflare-image";
  const fetchImpl = options.fetch ?? fetch;
  const jobs = new Map<string, JobResult>();
  const endpoint = options.baseURL.replace(/\/+$/, "");
  const img2img = /img2img/i.test(options.model);

  const capabilities = new Set<ImageCap>([
    ImageCap.TextToImage,
    ...(img2img ? [ImageCap.ReferenceImages, ImageCap.Edit] : []),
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

  async function send(
    model: string,
    body: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<readonly GeneratedImage[]> {
    const response = await fetchImpl(`${endpoint}/run/${model}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal,
    });

    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    if (!response.ok) {
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = { message: text };
      }
      throw new CloudflareRequestError(response.status, errorMessage(parsed) ?? "unknown");
    }

    if (contentType.startsWith("image/") || contentType === "application/octet-stream") {
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw new Error("image_generation_empty");
      }
      return [
        {
          mime: contentType.startsWith("image/") ? contentType : "image/png",
          base64: bytes.toString("base64"),
        },
      ];
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = { message: text };
    }
    const collected = { images: [] as GeneratedImage[], urls: [] as string[] };
    collectImages(parsed, collected);
    for (const imageUrl of collected.urls) {
      collected.images.push(await downloadImage(imageUrl, signal));
    }
    if (collected.images.length === 0) {
      throw new Error(`image_generation_failed:${errorMessage(parsed) ?? "empty response"}`);
    }
    return collected.images;
  }

  async function generate(request: ImageRequest): Promise<readonly GeneratedImage[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 180_000);

    try {
      const body: Record<string, unknown> = {
        ...options.extra,
        ...request.params?.extra,
        prompt: request.prompt,
      };
      const size = requestSize(request, options.size);
      if (size) {
        body.width = size.width;
        body.height = size.height;
      }
      if (img2img) {
        const reference = request.references?.find((item) => item.uri.startsWith("data:"));
        const data = reference ? parseDataUrl(reference.uri) : undefined;
        if (data) {
          body.image = Array.from(Buffer.from(data.base64, "base64"));
        }
      }

      try {
        return await send(options.model, body, controller.signal);
      } catch (error) {
        if (isModelAccessDenied(error) && options.model !== FALLBACK_MODEL) {
          const fallbackBody = { ...body };
          delete fallbackBody.image;
          try {
            return await send(FALLBACK_MODEL, fallbackBody, controller.signal);
          } catch (fallbackError) {
            if (fallbackError instanceof CloudflareRequestError) {
              throw new Error(friendlyMessage(fallbackError));
            }
            throw fallbackError;
          }
        }
        if (error instanceof CloudflareRequestError) {
          throw new Error(friendlyMessage(error));
        }
        throw error;
      }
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
