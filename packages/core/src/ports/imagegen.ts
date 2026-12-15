import type { ImageRef } from "../models/offer";
import type { ImageExecutionOptions, ImageParams, ImageRequest } from "../models/preview";
import type { DataClass } from "../models/privacy";

export const ImageCap = {
  TextToImage: "text_to_image",
  ReferenceImages: "reference_images",
  MultiReference: "multi_reference",
  Edit: "edit",
} as const;
export type ImageCap = (typeof ImageCap)[keyof typeof ImageCap];

export interface CostEstimate {
  readonly amount: number;
  readonly currency: string;
  readonly note?: string;
}

export interface JobRef {
  readonly id: string;
  readonly adapterId: string;
}

export type JobResult =
  | { readonly status: "pending" }
  | {
      readonly status: "succeeded";
      readonly images: readonly ImageRef[];
      readonly meta?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly status: "failed";
      readonly error: string;
      readonly failure?: {
        readonly code: string;
        readonly status?: number;
        readonly retryable: boolean;
      };
    };

export interface GeneratedImage {
  readonly mime: string;
  readonly base64: string;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface ImageGenerator {
  readonly id: string;
  readonly label?: string;
  readonly model?: string;
  readonly capabilities: ReadonlySet<ImageCap>;
  readonly dataLeavesDevice: boolean;
  readonly dataClasses: ReadonlySet<DataClass>;
  readonly maxReferences?: number;
  readonly cacheConfiguration?: string;
  resolveOptions?(params?: ImageParams): ImageExecutionOptions;
  estimateCost?(request: ImageRequest): CostEstimate;
  generate(request: ImageRequest): Promise<readonly GeneratedImage[]>;
  submit(request: ImageRequest): Promise<JobRef>;
  poll(job: JobRef): Promise<JobResult>;
}

/** Fixed diagnostics for untrusted provider responses. Raw upstream text is discarded. */
export class ImageGenerationError<Code extends string = string> extends Error {
  constructor(
    readonly code: Code,
    readonly status: number | undefined,
    readonly retryable: boolean,
    message: string = code,
  ) {
    super(message);
    this.name = "ImageGenerationError";
  }
}

export function imageJobFailure(error: unknown): Extract<JobResult, { status: "failed" }> {
  if (error instanceof ImageGenerationError) {
    return {
      status: "failed",
      error: error.message,
      failure: { code: error.code, status: error.status, retryable: error.retryable },
    };
  }
  return {
    status: "failed",
    error: "image_generation_failed",
    failure: { code: "image_generation_failed", retryable: false },
  };
}

export function readImageJobResult(result: JobResult | undefined): JobResult {
  if (result?.status === "succeeded" && result.images.length === 0) {
    return { status: "failed", error: "job_image_not_persisted" };
  }
  return result ?? { status: "failed", error: "job_result_missing" };
}

export function imageHttpErrorCode(status: number): string {
  if (status === 401 || status === 403) return "auth_error";
  if (status === 402) return "insufficient_credits";
  if (status === 429) return "rate_limit";
  return status >= 500 ? "server_error" : "bad_request";
}
