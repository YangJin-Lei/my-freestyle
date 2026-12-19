import { z } from "zod";
import type { ImageRef } from "./offer";

export const PreviewTier = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type PreviewTier = z.infer<typeof PreviewTier>;

export const VisualGuideMode = z.enum(["off", "auto_server", "client_composite"]);
export type VisualGuideMode = z.infer<typeof VisualGuideMode>;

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
  readonly defaultComplexity?: string;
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

const ProportionAnchorBoxSchema = z.object({
  centerX: z.number(),
  topY: z.number(),
  bottomY: z.number(),
  leftX: z.number(),
  rightX: z.number(),
});

const CameraPerspectiveSchema = z.object({
  source: z.enum(["user_manual", "exif", "user_preset", "inferred"]),
  focalLength35mm: z.number().positive().optional(),
  distanceInputCm: z.number().positive().optional(),
  estimatedDistanceCm: z.number().positive().optional(),
  distanceSemantics: z
    .enum(["optical_path", "subject_to_mirror", "exif_pinhole_proxy", "preset_optical"])
    .optional(),
  distanceCategory: z.enum(["close", "medium", "far"]),
  pitchAngle: z.enum(["top_down", "eye_level", "low_angle"]),
  pitchScaleRatio: z.number().positive().optional(),
  frontPlaneMagnification: z.number().positive(),
  torsoLocalScaleUsed: z.boolean(),
  promptCue: z.string().min(1),
});

export const ProportionResultSchema = z.object({
  estimatedDrapeTakeupCm: z.number().nonnegative().optional(),
  mode: z.enum(["full_body", "half_body_torso", "half_body_shoulder", "upper_body_head_shoulder"]),
  confidence: z.enum(["high", "medium", "low"]),
  confidenceScore: z.number().min(0).max(1),
  pxPerCmY: z.number().positive(),
  pxPerCmX: z.number().positive(),
  aspectScaleRatio: z.number().positive(),
  overlayHeightRatio: z.number().positive(),
  overlayWidthRatio: z.number().positive(),
  shoulderWidthRatio: z.number().positive(),
  anchor: ProportionAnchorBoxSchema,
  hemOffsetFromWaistCm: z.number(),
  hemOffsetFromHipCm: z.number(),
  hemZone: z.enum(["cropped", "short", "regular", "long_hip", "coat"]).optional(),
  hemPlacementDescription: z.string().min(1),
  estimatedWaistY: z.number(),
  estimatedHipY: z.number(),
  cameraPerspective: CameraPerspectiveSchema.optional(),
  warnings: z.array(z.string()).readonly(),
  garmentLengthCm: z.number().positive().optional(),
  sleeveLengthCm: z.number().positive().optional(),
});

export type ProportionResult = z.infer<typeof ProportionResultSchema>;

export const CompareGarmentSchema = z.object({
  selectedSize: z.string().optional(),
  fit: z.string().optional(),
  garmentLengthCm: z.number().positive().optional(),
  garmentShoulderCm: z.number().positive().optional(),
  garmentChestCm: z.number().positive().optional(),
  sleeveLengthCm: z.number().positive().optional(),
});
export type CompareGarment = z.infer<typeof CompareGarmentSchema>;

export const PreviewBatchInput = z.object({
  candidateCount: z.union([z.literal(1), z.literal(2)]).default(1),
  abMode: z.enum(["same_spec", "compare_spec"]).default("same_spec"),
  compareGarment: CompareGarmentSchema.optional(),
});
export type PreviewBatchInput = z.input<typeof PreviewBatchInput>;

export const FaceEngine = z.string().min(1);
export const FaceCosineSimilarity = z.number().min(-1).max(1);

export const CandidateObjectiveScore = z.object({
  overall: z.number(),
  backgroundStability: z.number(),
  faceStability: z.number(),
  framingDriftPx: z.number().optional(),
  garmentCoverageScore: z.number().optional(),
  observedBottomY: z.number().min(0).max(1).nullish(),
  faceCosineSimilarity: FaceCosineSimilarity.optional(),
  faceEngine: FaceEngine.optional(),
  verdict: z.enum(["stable", "acceptable", "drift_warning"]),
  badge: z.literal("objectively_stabler").optional(),
  notes: z.array(z.string()),
});
export type CandidateObjectiveScore = z.infer<typeof CandidateObjectiveScore>;

export const PreviewCandidate = z.object({
  variantIndex: z.number().int().min(0).max(1),
  label: z.enum(["A", "B"]),
  specLabel: z.string().optional(),
  assetId: z.string().min(1),
  url: z.string().min(1),
  mime: z.string().min(1),
  cached: z.boolean(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  proportion: ProportionResultSchema.optional(),
  objectiveScore: CandidateObjectiveScore.optional(),
});
export type PreviewCandidate = z.infer<typeof PreviewCandidate>;

export const HemDeltaComparison = z.object({
  targetDeltaNorm: z.number(),
  observedDeltaNorm: z.number().nullable(),
  directionMatched: z.boolean().nullable(),
  accuracyScore: z.number().min(0).max(100).nullable(),
});
export type HemDeltaComparison = z.infer<typeof HemDeltaComparison>;

export const PreviewDiagnostic = z.object({
  code: z.literal("face_identity_drift"),
  variantIndex: z.number().int().min(0).max(1),
  assetId: z.string().min(1),
  faceStability: z.number(),
  faceCosineSimilarity: FaceCosineSimilarity.optional(),
  faceEngine: FaceEngine.optional(),
});
export type PreviewDiagnostic = z.infer<typeof PreviewDiagnostic>;

export const PreviewBatchResult = z.object({
  batchId: z.string().min(1),
  candidates: z.array(PreviewCandidate),
  recommendedVariantIndex: z.number().int().min(0).max(1).optional(),
  evaluatorStatus: z.enum(["scored", "skipped", "unavailable"]),
  warnings: z.array(z.string()).optional(),
  diagnostics: z.array(PreviewDiagnostic).optional(),
  hemDeltaComparison: HemDeltaComparison.optional(),
});
export type PreviewBatchResult = z.infer<typeof PreviewBatchResult>;

export const CompareFacesInput = z.object({
  subjectAssetId: z.string().min(1),
  candidateAssetIds: z.array(z.string().min(1)).min(1).max(8),
  subjectHeadTopY: z.number().min(0).max(1).optional(),
  returnCrops: z.boolean().optional(),
});
export type CompareFacesInput = z.infer<typeof CompareFacesInput>;

export const FaceComparison = z.object({
  assetId: z.string().min(1),
  faceCosineSimilarity: FaceCosineSimilarity.optional(),
  faceStability: z.number().optional(),
  faceEngine: FaceEngine.optional(),
  cropBase64: z.string().min(1).optional(),
  landmarkDriftNorm: z.number().nonnegative().optional(),
  toneShiftLab: z.number().nonnegative().optional(),
  sharpnessRatio: z.number().nonnegative().optional(),
  verdict: z.enum(["pass", "warn", "fail"]).optional(),
  warnings: z.array(z.string()).optional(),
});
export type FaceComparison = z.infer<typeof FaceComparison>;

export const CompareFacesResult = z.discriminatedUnion("available", [
  z.object({
    available: z.literal(true),
    faceEngine: FaceEngine.optional(),
    subjectCropBase64: z.string().min(1).optional(),
    candidates: z.array(FaceComparison),
  }),
  z.object({
    available: z.literal(false),
    reason: z.enum(["evaluator_unavailable", "asset_not_found", "image_required"]),
  }),
]);
export type CompareFacesResult = z.infer<typeof CompareFacesResult>;

export const PreferenceReasonCode = z.enum([
  "better_fit",
  "accurate_length",
  "better_face",
  "better_texture",
  "natural_pose",
  "better_lighting",
]);
export type PreferenceReasonCode = z.infer<typeof PreferenceReasonCode>;

export const PreferenceProfileInput = z.object({ category: z.string().trim().min(1).optional() });
export type PreferenceProfileInput = z.infer<typeof PreferenceProfileInput>;

export const RecordPreferenceInput = PreferenceProfileInput.extend({
  batchId: z.string().trim().min(1),
  stage: z.enum(["apparel", "outfit", "pose"]),
  winnerAssetId: z.string().trim().min(1),
  loserAssetId: z.string().trim().min(1).optional(),
  winnerVariantIndex: z.number().int().min(0).max(1),
  reasons: z.array(PreferenceReasonCode),
  fit: z.string().trim().min(1).optional(),
  selectedSize: z.string().trim().min(1).optional(),
  garmentLengthCm: z.number().positive().optional(),
  garmentChestCm: z.number().positive().optional(),
  model: z.string().trim().min(1).optional(),
  complexity: z.string().trim().min(1).optional(),
  objectiveScores: z.record(z.string(), z.number()).optional(),
});
export type RecordPreferenceInput = z.infer<typeof RecordPreferenceInput>;

export const UserPreferenceProfile = z.object({
  totalSelections: z.number().int().nonnegative(),
  source: z.enum(["python_evaluator", "ts_fallback"]),
  preferredFit: z.string().optional(),
  chestEaseBiasCm: z.number(),
  lengthBiasCm: z.number(),
  preferredComplexity: z.enum(["low", "medium", "high"]).optional(),
  topReasons: z.array(
    z.object({ code: PreferenceReasonCode, count: z.number().int().nonnegative() }),
  ),
  promptHint: z.string().optional(),
  summaryZh: z.string(),
  summaryEn: z.string(),
});
export type UserPreferenceProfile = z.infer<typeof UserPreferenceProfile>;

export const RecordPreferenceResult = z.object({
  recorded: z.literal(true),
  feedbackId: z.string().min(1),
  totalSelections: z.number().int().nonnegative(),
  profile: UserPreferenceProfile,
});
export type RecordPreferenceResult = z.infer<typeof RecordPreferenceResult>;

export const ImageComplexitySchema = z.enum(["low", "medium", "high", "auto"]);

export function defaultApparelComplexity(model?: string) {
  return model?.toLowerCase() === "openai/gpt-image-2.6-sunburst" ? "low" : undefined;
}

export const PreviewInput = PreviewBatchInput.extend({
  scene: PreviewScene,
  complexity: ImageComplexitySchema.optional(),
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
export type PreviewInput = z.input<typeof PreviewInput>;

export const ImageQualitySchema = z.enum(["low", "medium", "high", "x-high", "max"]);

export const PosePresetSchema = z.enum([
  "natural_candid",
  "ai_freestyle",
  "three_quarter_turn",
  "hands_in_pockets",
  "walking_stride",
  "slight_lean",
  "back_three_quarter",
]);
export type PosePresetId = z.infer<typeof PosePresetSchema>;

export const PosePreviewInput = PreviewBatchInput.extend({
  subjectOnly: z.boolean().optional(),
  anchorResultAssetId: z.string().min(1),
  originalSubjectAssetId: z.string().min(1).optional(),
  posePreset: PosePresetSchema,
  customPoseNote: z.string().trim().max(160).optional(),
  framing: z.enum(["full", "mid"]).default("full"),
  preserveBackground: z.boolean().default(true),
  scenePresetId: z.string().trim().min(1).max(128).optional(),
  garmentSummary: z.string().trim().max(240).optional(),
  sourceDimensions: z
    .object({ width: z.number().positive(), height: z.number().positive() })
    .optional(),
  quality: ImageQualitySchema.optional(),
  complexity: ImageComplexitySchema.optional(),
  forceRefresh: z.boolean().optional(),
});
export type PosePreviewInput = z.input<typeof PosePreviewInput>;

export const PreviewStatus = z.object({
  configured: z.boolean(),
  provider: z.string().optional(),
  label: z.string().optional(),
  model: z.string().optional(),
  message: z.string().optional(),
});
export type PreviewStatus = z.infer<typeof PreviewStatus>;

export const PreviewFailure = z.object({
  code: z.string(),
  status: z.number().int().optional(),
  retryable: z.boolean(),
  maxReferences: z.number().int().optional(),
  actualReferences: z.number().int().optional(),
});

const PreviewImageResult = z.object({
  status: z.literal("succeeded"),
  assetId: z.string().min(1),
  url: z.string().min(1),
  mime: z.string().min(1),
  provider: z.string().min(1),
  label: z.string().optional(),
  prompt: z.string().min(1),
});
const PreviewUnconfigured = z.object({
  status: z.literal("unconfigured"),
  message: z.string().min(1),
});
const PreviewFailed = z.object({
  status: z.literal("failed"),
  message: z.string().min(1),
});

export const PreviewResult = z.discriminatedUnion("status", [
  PreviewImageResult,
  PreviewUnconfigured,
  PreviewFailed,
]);
export type PreviewResult = z.infer<typeof PreviewResult>;

export const PreviewGenerateResult = z.discriminatedUnion("status", [
  PreviewBatchResult.extend(
    PreviewImageResult.partial({
      assetId: true,
      url: true,
      mime: true,
      prompt: true,
    }).shape,
  ).extend({
    cached: z.boolean().optional(),
    cacheKey: z.string().optional(),
    proportion: ProportionResultSchema.optional(),
  }),
  PreviewBatchResult.partial().extend(PreviewUnconfigured.shape),
  PreviewBatchResult.partial().extend(PreviewFailed.shape).extend({
    error: PreviewFailure.optional(),
  }),
]);
export type PreviewGenerateResult = z.infer<typeof PreviewGenerateResult>;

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
