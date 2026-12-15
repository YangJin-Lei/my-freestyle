import { z } from "zod";
import type { ImageRef } from "./offer";

export const PreviewTier = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type PreviewTier = z.infer<typeof PreviewTier>;

export interface SelectionRef {
  readonly category: string;
  readonly offerId: string;
  readonly skuId?: string;
}

export const Annotation = z.object({
  label: z.string().min(1),
  value: z.string().min(1),
  detail: z.string().optional(),
});
export type Annotation = z.infer<typeof Annotation>;

export interface PreviewConstraints {
  readonly aspectRatio?: string;
  readonly background?: string;
  readonly noPortrait?: boolean;
  readonly notes?: string;
}

export interface PreviewSpec {
  readonly category: string;
  readonly selection: SelectionRef;
  readonly subject: Record<string, unknown>;
  readonly itemRefs: readonly ImageRef[];
  readonly annotations: readonly Annotation[];
  readonly constraints: PreviewConstraints;
}

export interface ImageParams {
  /** Dimensions of the reference framing, before provider-specific output sizing. */
  readonly width?: number;
  readonly height?: number;
  readonly seed?: number;
  readonly extra?: Record<string, unknown>;
}

export interface ImageExecutionOptions {
  readonly size?: string;
  readonly aspectRatio?: string;
  readonly resolution?: string;
  readonly quality?: string;
  readonly complexity?: string;
  /** Expected raster size when a provider resolves an aspect ratio to pixels. */
  readonly estimatedDimensions?: { readonly width: number; readonly height: number };
}

export interface ImageRequest {
  readonly prompt: string;
  readonly references?: readonly ImageRef[];
  readonly mask?: ImageRef;
  readonly params?: ImageParams;
  readonly execution?: ImageExecutionOptions;
  readonly tier: PreviewTier;
}

export interface FileRef {
  readonly path: string;
  readonly sha256: string;
}

export const PreviewScene = z.enum(["apparel", "hair", "outfit"]);
export type PreviewScene = z.infer<typeof PreviewScene>;

export const PreviewSizeRow = z.object({
  label: z.string().min(1),
  measurements: z.record(z.string(), z.number().positive()),
});
export type PreviewSizeRow = z.infer<typeof PreviewSizeRow>;

export const PreviewInput = z.object({
  scene: PreviewScene,
  subjectAssetId: z.string().min(1),
  purchaseId: z.string().min(1).optional(),
  referenceAssetIds: z.array(z.string().min(1)).max(8).optional(),
  itemNames: z.array(z.string().min(1)).max(16).optional(),
  itemCategories: z.array(z.string().min(1)).max(16).optional(),
  title: z.string().optional(),
  brand: z.string().optional(),
  sizeLabel: z.string().optional(),
  sizeChart: z.array(PreviewSizeRow).max(10).optional(),
  notes: z.string().optional(),
});
export type PreviewInput = z.infer<typeof PreviewInput>;

export const PreviewStatus = z.object({
  configured: z.boolean(),
  provider: z.string().optional(),
  label: z.string().optional(),
  model: z.string().optional(),
  message: z.string().optional(),
});
export type PreviewStatus = z.infer<typeof PreviewStatus>;

export const PreviewResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("succeeded"),
    assetId: z.string().min(1),
    url: z.string().min(1),
    mime: z.string().min(1),
    provider: z.string().min(1),
    label: z.string().optional(),
    prompt: z.string().min(1),
  }),
  z.object({
    status: z.literal("unconfigured"),
    message: z.string().min(1),
  }),
  z.object({
    status: z.literal("failed"),
    message: z.string().min(1),
  }),
]);
export type PreviewResult = z.infer<typeof PreviewResult>;

export const JobStatus = z.enum(["pending", "running", "succeeded", "failed"]);
export type JobStatus = z.infer<typeof JobStatus>;

export const PreviewJob = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  status: JobStatus,
  payload: z.unknown().optional(),
  result: z.unknown().optional(),
  attempts: z.number().int().min(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type PreviewJob = z.infer<typeof PreviewJob>;

export const PreviewJobsInput = z.object({
  limit: z.number().int().min(1).max(200).optional(),
});
export type PreviewJobsInput = z.infer<typeof PreviewJobsInput>;

export const PreviewJobsResult = z.object({
  jobs: z.array(PreviewJob),
});
export type PreviewJobsResult = z.infer<typeof PreviewJobsResult>;
