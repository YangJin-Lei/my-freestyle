import type { MotionAssetMime, MotionDuration, MotionMode, MotionPresetId } from "../models/motion";

export interface VideoFrame {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

interface VideoGenerationOptions {
  readonly preset: MotionPresetId;
  readonly durationSec: MotionDuration;
  readonly prompt: string;
  readonly startImage: VideoFrame;
}

export type VideoGenerationRequest = VideoGenerationOptions &
  (
    | { readonly mode: "single_image_motion"; readonly endImage?: never }
    | { readonly mode: "first_last_frame_turn"; readonly endImage: VideoFrame }
  );

export interface VideoGenerationResult {
  readonly mime: MotionAssetMime;
  readonly bytes: Uint8Array;
}

export interface VideoQuote {
  readonly minUsd: number;
  readonly maxUsd: number;
  readonly estimatedWaitSec: number;
}

export interface VideoGenPort {
  readonly id: string;
  readonly model: string;
  readonly cacheConfiguration: string;
  readonly supportedModes: readonly MotionMode[];
  estimate(durationSec: MotionDuration): VideoQuote;
  generate(
    request: VideoGenerationRequest,
    reportProgress: (percent: number) => Promise<void>,
  ): Promise<VideoGenerationResult>;
}

export class VideoGenerationError extends Error {
  constructor(
    readonly code:
      | "motion_provider_rejected"
      | "motion_provider_unavailable"
      | "motion_provider_timeout"
      | "motion_provider_invalid_response"
      | "motion_provider_failed",
    readonly retryable: boolean,
  ) {
    super(code);
    this.name = "VideoGenerationError";
  }
}
