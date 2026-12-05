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
  readonly width?: number;
  readonly height?: number;
  readonly seed?: number;
  readonly extra?: Record<string, unknown>;
}

export interface ImageRequest {
  readonly prompt: string;
  readonly references?: readonly ImageRef[];
  readonly mask?: ImageRef;
  readonly params?: ImageParams;
  readonly tier: PreviewTier;
}

export interface FileRef {
  readonly path: string;
  readonly sha256: string;
}
