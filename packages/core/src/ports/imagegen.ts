import type { ImageRef } from "../models/offer";
import type { ImageRequest } from "../models/preview";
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
  | { readonly status: "failed"; readonly error: string };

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
  estimateCost?(request: ImageRequest): CostEstimate;
  generate(request: ImageRequest): Promise<readonly GeneratedImage[]>;
  submit(request: ImageRequest): Promise<JobRef>;
  poll(job: JobRef): Promise<JobResult>;
}
