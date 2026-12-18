import {
  type ABMode,
  assetUrl,
  type CompareGarmentSpec,
  type EvaluatorStatus,
  type FitStyle,
  type GarmentSizeSource,
  type GarmentSpecPayload,
  type MirrorPreviewInput,
  type MirrorPreviewResult,
  type MotionCreatePayload,
  type MotionJobOutput,
  type MotionMode,
  type MotionPresetId,
  type OutfitItemInput,
  type OutfitItemLayout,
  type PoseDerivePayload,
  type PosePresetId,
  type PreferenceReasonCode,
  type PreviewCandidateItem,
  type PreviewGenerateResult,
  type PreviewProportionPayload,
  type ReferenceRoleEntry,
  type SizeChartRow,
  type UserPreferenceProfile,
  type VisualGuideMode,
  type WardrobeItem,
} from "../../api";
import { createTranslator, type Locale } from "../../lib/i18n";
import type {
  StudioDerivedPoseRecord,
  StudioOutputBatchMeta,
  StudioOutputBatchRecord,
  StudioOutputBatchStage,
  StudioOutputBatchStatus,
} from "../../lib/studioStore";
import type { StudioAnchorState, StudioStageTransition, StudioStageView } from "./types";

export interface StudioApparelPayloadArgs {
  readonly subjectAssetId: string;
  readonly garmentAssetId?: string;
  readonly garmentRefRole: "garment" | "size_chart";
  readonly title?: string;
  readonly brand?: string;
  readonly selectedSize?: string;
  readonly sizeSource?: GarmentSizeSource;
  readonly sizeChart?: readonly SizeChartRow[];
  readonly garmentLengthCm: number;
  readonly garmentShoulderCm: number;
  readonly garmentChestCm: number;
  readonly sleeveLengthCm?: number;
  readonly fitStyle?: "" | FitStyle;
  readonly fabric?: string;
  readonly effectiveHeightCm?: number;
  readonly proportion?: PreviewProportionPayload;
  readonly width?: number;
  readonly height?: number;
  readonly forceRefresh?: boolean;
  readonly visualGuideMode?: VisualGuideMode;
  readonly visualGuideAssetId?: string;
  readonly candidateCount?: 1 | 2;
  readonly abMode?: ABMode;
  readonly compareGarment?: CompareGarmentSpec;
}

export function buildStudioApparelPayload(args: StudioApparelPayloadArgs): MirrorPreviewInput {
  const referenceRoles: ReferenceRoleEntry[] = [
    { assetId: args.subjectAssetId, role: "subject", label: "本人照" },
  ];
  const referenceAssetIds: string[] = [];
  if (args.garmentAssetId) {
    referenceAssetIds.push(args.garmentAssetId);
    referenceRoles.push({
      assetId: args.garmentAssetId,
      role: args.garmentRefRole,
      label:
        args.garmentRefRole === "size_chart" ? "尺码表截图" : args.title?.trim() || "商品款式图",
    });
  }

  const garmentSpec: GarmentSpecPayload = {
    fit: args.fitStyle || undefined,
    fabric: args.fabric?.trim() || undefined,
    selectedSize: args.selectedSize?.trim() || undefined,
    sizeSource: args.sizeSource ?? "manual",
    garmentLengthCm: args.garmentLengthCm,
    garmentShoulderCm: args.garmentShoulderCm,
    garmentChestCm: args.garmentChestCm,
    sleeveLengthCm: args.sleeveLengthCm,
  };

  return {
    scene: "apparel",
    subjectAssetId: args.subjectAssetId,
    referenceAssetIds,
    referenceRoles,
    hasCompositeBase: false,
    title: args.title?.trim() || undefined,
    brand: args.brand?.trim() || undefined,
    sizeLabel: args.selectedSize?.trim() || undefined,
    sizeChart: args.sizeChart ? [...args.sizeChart] : [],
    effectiveHeightCm: args.effectiveHeightCm,
    garment: garmentSpec,
    proportion: args.proportion,
    width: args.width,
    height: args.height,
    forceRefresh: args.forceRefresh,
    ...(args.visualGuideMode ? { visualGuideMode: args.visualGuideMode } : {}),
    ...(args.visualGuideAssetId ? { visualGuideAssetId: args.visualGuideAssetId } : {}),
    ...(args.candidateCount !== undefined ? { candidateCount: args.candidateCount } : {}),
    ...(args.abMode ? { abMode: args.abMode } : {}),
    ...(args.compareGarment ? { compareGarment: args.compareGarment } : {}),
  };
}

export function slotForWardrobeCategory(category: string): string {
  switch (category) {
    case "top":
      return "top";
    case "outerwear":
      return "outerwear";
    case "bottom":
      return "bottom";
    case "dress":
      return "dress";
    case "shoes":
      return "shoes";
    case "bag":
      return "bag";
    default:
      return "accessory";
  }
}

export interface StudioOutfitLayerBuildInput {
  readonly item: WardrobeItem;
  readonly layout: OutfitItemLayout;
}

export interface StudioOutfitPayloadArgs {
  readonly subjectAssetId: string;
  readonly compositeAssetId: string;
  readonly layers: readonly StudioOutfitLayerBuildInput[];
  readonly effectiveHeightCm?: number;
  readonly proportion?: PreviewProportionPayload;
  readonly width?: number;
  readonly height?: number;
  readonly notes?: string;
  readonly forceRefresh?: boolean;
  readonly visualGuideMode?: VisualGuideMode;
  readonly visualGuideAssetId?: string;
  readonly candidateCount?: 1 | 2;
  readonly abMode?: ABMode;
}

export function buildStudioOutfitPayload(args: StudioOutfitPayloadArgs): MirrorPreviewInput {
  const referenceRoles: ReferenceRoleEntry[] = [
    { assetId: args.subjectAssetId, role: "subject", label: "本人基准照" },
    { assetId: args.compositeAssetId, role: "composite_base", label: "比例合成底图" },
  ];
  const referenceAssetIds: string[] = [];
  const seenAssets = new Set<string>([args.subjectAssetId, args.compositeAssetId]);

  const outfitItems: OutfitItemInput[] = args.layers.map(({ item, layout }) => {
    const slot = slotForWardrobeCategory(item.category);
    const assetId = item.assetId;
    if (assetId && !seenAssets.has(assetId)) {
      seenAssets.add(assetId);
      referenceAssetIds.push(assetId);
      referenceRoles.push({
        assetId,
        role: "outfit_item",
        label: item.title.trim() || slot,
        slot,
      });
    }
    const fitTag = item.tags.find((t) => t === "slim" || t === "regular" || t === "oversized");
    const fabricTag = item.tags.find((t) => t && t !== fitTag);
    return {
      slot,
      title: item.title.trim() || undefined,
      assetId,
      sleeveLengthCm: item.measurements.sleeveLengthCm,
      fit: fitTag,
      fabric: fabricTag,
      layout,
      measurements: {
        lengthCm: item.measurements.lengthCm,
        shoulderWidthCm: item.measurements.shoulderWidthCm,
        chestCm: item.measurements.chestCm,
        sleeveLengthCm: item.measurements.sleeveLengthCm,
      },
      placement: {
        x: layout.centerX,
        y: layout.topY,
        widthRatio: layout.widthRatio,
        heightRatio: layout.heightRatio,
      },
    };
  });

  return {
    scene: "outfit",
    subjectAssetId: args.subjectAssetId,
    compositeAssetId: args.compositeAssetId,
    hasCompositeBase: true,
    referenceAssetIds,
    referenceRoles,
    outfitItems,
    itemNames: args.layers.map(({ item }) => item.title),
    itemCategories: args.layers.map(({ item }) => slotForWardrobeCategory(item.category)),
    notes: args.notes?.trim() || undefined,
    effectiveHeightCm: args.effectiveHeightCm,
    proportion: args.proportion,
    width: args.width,
    height: args.height,
    forceRefresh: args.forceRefresh,
    ...(args.visualGuideMode ? { visualGuideMode: args.visualGuideMode } : {}),
    ...(args.visualGuideAssetId ? { visualGuideAssetId: args.visualGuideAssetId } : {}),
    ...(args.candidateCount !== undefined ? { candidateCount: args.candidateCount } : {}),
    ...(args.abMode ? { abMode: args.abMode } : {}),
  };
}

export interface StudioPosePayloadArgs {
  readonly anchorResultAssetId: string;
  readonly originalSubjectAssetId?: string;
  readonly posePreset: PosePresetId;
  readonly customPoseNote?: string;
  readonly framing?: "full" | "mid";
  readonly preserveBackground?: boolean;
  readonly scenePresetId?: string;
  readonly garmentSummary?: string;
  readonly sourceDimensions?: { readonly width: number; readonly height: number };
  readonly quality?: "low" | "medium" | "high" | "x-high" | "max";
  readonly forceRefresh?: boolean;
  readonly candidateCount?: 1 | 2;
  readonly abMode?: ABMode;
  readonly compareGarment?: CompareGarmentSpec;
}

export function buildStudioPoseDerivePayload(args: StudioPosePayloadArgs): PoseDerivePayload {
  const customNote = args.customPoseNote?.trim();
  const garmentSummary = args.garmentSummary?.trim();
  const sceneId = args.scenePresetId?.trim();
  return {
    anchorResultAssetId: args.anchorResultAssetId,
    ...(args.originalSubjectAssetId ? { originalSubjectAssetId: args.originalSubjectAssetId } : {}),
    posePreset: args.posePreset,
    ...(customNote ? { customPoseNote: customNote } : {}),
    framing: args.framing ?? "full",
    preserveBackground: args.preserveBackground ?? true,
    ...(sceneId ? { scenePresetId: sceneId } : {}),
    ...(garmentSummary ? { garmentSummary } : {}),
    ...(args.sourceDimensions && args.sourceDimensions.width > 0 && args.sourceDimensions.height > 0
      ? { sourceDimensions: args.sourceDimensions }
      : {}),
    ...(args.quality ? { quality: args.quality } : {}),
    forceRefresh: Boolean(args.forceRefresh),
    ...(args.candidateCount !== undefined ? { candidateCount: args.candidateCount } : {}),
    ...(args.abMode ? { abMode: args.abMode } : {}),
    ...(args.compareGarment ? { compareGarment: args.compareGarment } : {}),
  };
}

export interface StudioMotionPayloadArgs {
  readonly startAssetId: string;
  readonly endAssetId?: string;
  readonly mode: MotionMode;
  readonly motionPreset: MotionPresetId;
  readonly durationSec?: 3 | 5;
  readonly customMotionNote?: string;
  readonly forceRefresh?: boolean;
}

export function buildStudioMotionCreatePayload(args: StudioMotionPayloadArgs): MotionCreatePayload {
  const note = args.customMotionNote?.trim();
  return {
    startAssetId: args.startAssetId,
    ...(args.mode === "first_last_frame_turn" && args.endAssetId
      ? { endAssetId: args.endAssetId }
      : {}),
    mode: args.mode,
    motionPreset: args.motionPreset,
    durationSec: args.durationSec ?? 3,
    ...(note ? { customMotionNote: note } : {}),
    forceRefresh: Boolean(args.forceRefresh),
  };
}

export type MotionPollDecision = "continue" | "succeeded" | "failed" | "unavailable";

export function evaluateMotionJobPoll(job: MotionJobOutput): MotionPollDecision {
  if (job.available === false || job.status === "unavailable") {
    return "unavailable";
  }
  if (job.status === "succeeded") {
    return "succeeded";
  }
  if (job.status === "failed") {
    return "failed";
  }
  return "continue";
}

export function isSamePoseStageView(view: StudioStageView): boolean {
  return view === "subject" || view === "anchor";
}

export function computeStageTransitionKind(
  previousView: StudioStageView | undefined,
  nextView: StudioStageView,
): StudioStageTransition {
  if (!previousView || previousView === nextView) {
    return "none";
  }
  if (isSamePoseStageView(previousView) && isSamePoseStageView(nextView)) {
    return "wipe";
  }
  return "crossfade";
}

export type PreviewSucceededLike =
  | Extract<MirrorPreviewResult, { readonly status: "succeeded" }>
  | Extract<PreviewGenerateResult, { readonly status: "succeeded" }>;

export function normalizePreviewCandidates(
  result: PreviewSucceededLike,
): readonly PreviewCandidateItem[] {
  if (result.candidates && result.candidates.length > 0) {
    return result.candidates.map((item, idx) => {
      const { proportion, ...rest } = item;
      const mapped: PreviewCandidateItem = {
        ...rest,
        variantIndex: item.variantIndex ?? idx,
        label: item.label ?? (item.variantIndex === 1 ? "B" : "A"),
        url: item.url || assetUrl(item.assetId),
        ...(proportion && "cameraPerspective" in proportion && proportion.cameraPerspective
          ? { proportion: proportion as PreviewProportionPayload }
          : {}),
      };
      return mapped;
    });
  }
  if (!result.assetId) {
    return [];
  }
  return [
    {
      variantIndex: 0,
      label: result.label === "B" ? "B" : "A",
      assetId: result.assetId,
      url: result.url || assetUrl(result.assetId),
      mime: result.mime,
      provider: result.provider,
      cached: result.cached,
      cacheKey: result.cacheKey,
    },
  ];
}

export interface CreateRunningBatchArgs {
  readonly batchId: string;
  readonly stage: StudioOutputBatchStage;
  readonly title: string;
  readonly createdAt?: number;
  readonly anchorProportion?: PreviewProportionPayload;
  readonly meta: StudioOutputBatchMeta;
}

export function createRunningOutputBatch(args: CreateRunningBatchArgs): StudioOutputBatchRecord {
  return {
    batchId: args.batchId,
    stage: args.stage,
    title: args.title,
    createdAt: args.createdAt ?? Date.now(),
    status: "running",
    progress: 12,
    candidates: [],
    anchorProportion: args.anchorProportion,
    meta: args.meta,
  };
}

export function prependOutputBatch(
  batches: readonly StudioOutputBatchRecord[],
  nextBatch: StudioOutputBatchRecord,
): StudioOutputBatchRecord[] {
  const filtered = batches.filter((item) => item.batchId !== nextBatch.batchId);
  return [nextBatch, ...filtered];
}

export interface CompleteOutputBatchArgs {
  readonly resolvedBatchId?: string;
  readonly status: Exclude<StudioOutputBatchStatus, "running">;
  readonly candidates?: readonly PreviewCandidateItem[];
  readonly recommendedVariantIndex?: number;
  readonly evaluatorStatus?: EvaluatorStatus;
  readonly anchorProportion?: PreviewProportionPayload;
  readonly metaPatch?: Partial<StudioOutputBatchMeta>;
}

export function completeOutputBatch(
  batches: readonly StudioOutputBatchRecord[],
  targetBatchId: string,
  resolution: CompleteOutputBatchArgs,
): {
  readonly batches: StudioOutputBatchRecord[];
  readonly updatedBatch?: StudioOutputBatchRecord;
  readonly incrementUnread: boolean;
} {
  let updatedBatch: StudioOutputBatchRecord | undefined;
  const nextId = resolution.resolvedBatchId?.trim() || targetBatchId;
  const nextBatches = batches.map((item) => {
    if (item.batchId !== targetBatchId) {
      return item;
    }
    updatedBatch = {
      ...item,
      batchId: nextId,
      status: resolution.status,
      progress: resolution.status === "succeeded" ? 100 : item.progress,
      candidates: resolution.candidates ?? item.candidates,
      recommendedVariantIndex: resolution.recommendedVariantIndex ?? item.recommendedVariantIndex,
      evaluatorStatus: resolution.evaluatorStatus ?? item.evaluatorStatus,
      anchorProportion: resolution.anchorProportion ?? item.anchorProportion,
      meta: resolution.metaPatch ? { ...item.meta, ...resolution.metaPatch } : item.meta,
    };
    return updatedBatch;
  });
  return {
    batches: nextBatches,
    updatedBatch,
    incrementUnread: Boolean(updatedBatch && resolution.status === "succeeded"),
  };
}

export function applyWinnerToOutputBatch(
  batches: readonly StudioOutputBatchRecord[],
  batchId: string,
  winnerAssetId: string,
  reasons: readonly PreferenceReasonCode[],
): {
  readonly batches: StudioOutputBatchRecord[];
  readonly updatedBatch?: StudioOutputBatchRecord;
} {
  let updatedBatch: StudioOutputBatchRecord | undefined;
  const nextBatches = batches.map((item) => {
    if (item.batchId !== batchId) {
      return item;
    }
    updatedBatch = {
      ...item,
      winnerAssetId,
      winnerReasons: [...reasons],
    };
    return updatedBatch;
  });
  return { batches: nextBatches, updatedBatch };
}

export interface NonOverwritingStageSnapshot {
  readonly stageView: StudioStageView;
  readonly anchor?: StudioAnchorState;
  readonly derivedPoses: Partial<Record<PosePresetId, StudioDerivedPoseRecord>>;
}

export function resolveStageAfterBatchComplete(
  state: NonOverwritingStageSnapshot,
  _completedBatch: StudioOutputBatchRecord,
): NonOverwritingStageSnapshot {
  // Non-overwriting invariant: completing any generation batch never replaces the active mirror stage or anchor.
  return state;
}

export function resolveStageAfterPromoteCandidate(
  state: NonOverwritingStageSnapshot,
  batch: StudioOutputBatchRecord,
  candidate: PreviewCandidateItem,
  fallbackProportion?: PreviewProportionPayload,
): NonOverwritingStageSnapshot {
  if (batch.stage === "pose" && batch.meta.posePreset) {
    const preset = batch.meta.posePreset;
    return {
      anchor: state.anchor,
      derivedPoses: {
        ...state.derivedPoses,
        [preset]: {
          assetId: candidate.assetId,
          preserveBackground: batch.meta.scenePresetId === "keep_original",
          createdAt: Date.now(),
        },
      },
      stageView: preset,
    };
  }
  if (batch.stage === "motion") {
    return {
      ...state,
      stageView: "motion",
    };
  }
  const scene = batch.meta.scene ?? (batch.stage === "outfit" ? "outfit" : "apparel");
  const nextAnchor: StudioAnchorState = {
    scene,
    assetId: candidate.assetId,
    localPhotoId: "",
    url: candidate.url || assetUrl(candidate.assetId),
    providerLabel: candidate.provider ?? batch.meta.providerLabel,
    cached: candidate.cached ?? batch.meta.cached,
    proportion: candidate.proportion ?? batch.anchorProportion ?? fallbackProportion,
    garmentSummary: batch.meta.garmentSummary ?? batch.title,
  };
  return {
    anchor: nextAnchor,
    derivedPoses: {},
    stageView: "anchor",
  };
}

const FIT_LABELS: Readonly<Record<string, string>> = {
  slim: "修身",
  regular: "合身",
  oversized: "宽松",
};

export function formatPreferenceSummaryLine(
  profile?: UserPreferenceProfile,
  locale: Locale = "zh-CN",
): string | undefined {
  if (!profile || profile.totalSelections <= 0) {
    return undefined;
  }
  if (locale === "en-US") {
    if (profile.summaryEn?.trim()) {
      return profile.summaryEn.trim();
    }
    const parts: string[] = [];
    if (profile.preferredFit) {
      parts.push(`fit: ${profile.preferredFit}`);
    }
    if (typeof profile.lengthBiasCm === "number" && profile.lengthBiasCm !== 0) {
      const sign = profile.lengthBiasCm > 0 ? "+" : "";
      parts.push(`length ${sign}${profile.lengthBiasCm}cm`);
    }
    if (typeof profile.chestEaseBiasCm === "number" && profile.chestEaseBiasCm !== 0) {
      const sign = profile.chestEaseBiasCm > 0 ? "+" : "";
      parts.push(`chest ${sign}${profile.chestEaseBiasCm}cm`);
    }
    const detail = parts.length > 0 ? parts.join(" · ") : "synced to fit calibration";
    return `Learned from ${profile.totalSelections} picks: ${detail}`;
  }
  if (profile.summaryZh?.trim()) {
    return profile.summaryZh.trim();
  }
  const t = createTranslator(locale);
  const parts: string[] = [];
  if (profile.preferredFit) {
    parts.push(`偏${FIT_LABELS[profile.preferredFit] ?? profile.preferredFit}`);
  }
  if (typeof profile.lengthBiasCm === "number" && profile.lengthBiasCm !== 0) {
    const sign = profile.lengthBiasCm > 0 ? "+" : "";
    parts.push(`衣长 ${sign}${profile.lengthBiasCm}cm`);
  }
  if (typeof profile.chestEaseBiasCm === "number" && profile.chestEaseBiasCm !== 0) {
    const sign = profile.chestEaseBiasCm > 0 ? "+" : "";
    parts.push(`胸围 ${sign}${profile.chestEaseBiasCm}cm`);
  }
  const detail = parts.length > 0 ? parts.join(" · ") : t("studio.apparel.panelSubtitle");
  return `已学习 ${profile.totalSelections} 次选优：${detail}`;
}
