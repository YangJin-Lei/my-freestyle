import { z } from "zod";

export const MotionMode = z.enum(["single_image_motion", "first_last_frame_turn"]);
export type MotionMode = z.infer<typeof MotionMode>;

export const MotionPresetId = z.enum([
  "subtle_breeze",
  "slow_turn",
  "casual_walk",
  "fabric_showcase",
]);
export type MotionPresetId = z.infer<typeof MotionPresetId>;

export const MotionJobStatus = z.enum(["queued", "running", "succeeded", "failed"]);
export type MotionJobStatus = z.infer<typeof MotionJobStatus>;

export const MotionDuration = z.union([z.literal(3), z.literal(5)]);
export type MotionDuration = z.infer<typeof MotionDuration>;

export const MotionPreviewInput = z.object({
  startAssetId: z.string().min(1),
  endAssetId: z.string().min(1).optional(),
  mode: MotionMode,
  motionPreset: MotionPresetId,
  durationSec: MotionDuration.default(3),
  customMotionNote: z.string().trim().max(160).optional(),
  forceRefresh: z.boolean().optional(),
});
export type MotionPreviewInput = z.input<typeof MotionPreviewInput>;

export const MotionAssetMime = z.enum(["image/webp", "video/mp4", "video/webm"]);
export type MotionAssetMime = z.infer<typeof MotionAssetMime>;
