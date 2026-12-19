import type { CandidateObjectiveScore } from "../../../api";

export type GalleryTheme = "vell" | "maison";

export type GalleryStage = "apparel" | "outfit" | "pose" | "motion";

export type GalleryFilterTab = "all" | "stage1" | "stage2" | "stage3";

export type GalleryBatchStatus = "running" | "succeeded" | "failed";

export type GalleryEvaluatorStatus = "scored" | "skipped" | "unavailable";

export const PREFERENCE_REASON_CODES = [
  "better_fit",
  "accurate_length",
  "better_face",
  "better_texture",
  "natural_pose",
  "better_lighting",
] as const;

export type PreferenceReasonCode = (typeof PREFERENCE_REASON_CODES)[number];

export interface GalleryObjectiveScore
  extends Pick<CandidateObjectiveScore, "faceCosineSimilarity" | "faceEngine"> {
  readonly overall: number;
  readonly backgroundStability: number;
  readonly faceStability: number;
  readonly framingDriftPx?: number;
  readonly garmentCoverageScore?: number;
  readonly hemAlignment?: number;
  readonly verdict: "stable" | "acceptable" | "drift_warning";
  readonly badge?: "objectively_stabler";
  readonly notes: readonly string[];
}

export interface GalleryCandidateItem {
  readonly variantIndex: number;
  readonly label: "A" | "B";
  readonly specLabel?: string;
  readonly assetId: string;
  readonly url: string;
  readonly mime: string;
  readonly cached: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly objectiveScore?: GalleryObjectiveScore;
  readonly isVideo?: boolean;
}

export interface GalleryBatchItem {
  readonly batchId: string;
  readonly stage: GalleryStage;
  readonly title: string;
  readonly createdAt: string | number;
  readonly status: GalleryBatchStatus;
  readonly progress?: number;
  readonly candidates: readonly GalleryCandidateItem[];
  readonly recommendedVariantIndex?: number;
  readonly evaluatorStatus?: GalleryEvaluatorStatus;
  readonly winnerAssetId?: string;
  readonly winnerReasons?: readonly PreferenceReasonCode[];
  readonly errorMessage?: string;
}

export interface StudioOutputsGalleryProps {
  readonly theme: GalleryTheme;
  readonly batches: readonly GalleryBatchItem[];
  readonly activeAnchorAssetId?: string;
  readonly activeFilter?: GalleryFilterTab;
  readonly defaultFilter?: GalleryFilterTab;
  readonly onChangeFilter?: (filter: GalleryFilterTab) => void;
  readonly abOnly?: boolean;
  readonly defaultAbOnly?: boolean;
  readonly onChangeAbOnly?: (abOnly: boolean) => void;
  readonly onOpenLightbox: (batch: GalleryBatchItem, initialCandidateIndex?: number) => void;
  readonly onSetAnchor?: (batch: GalleryBatchItem, candidate: GalleryCandidateItem) => void;
  readonly onDownloadCandidate?: (batch: GalleryBatchItem, candidate: GalleryCandidateItem) => void;
  readonly onDeleteBatch?: (batchId: string) => void;
  readonly className?: string;
}

export interface StudioABLightboxProps {
  readonly theme: GalleryTheme;
  readonly open: boolean;
  readonly batch: GalleryBatchItem | null;
  readonly initialFocusIndex?: number;
  readonly activeAnchorAssetId?: string;
  readonly submittingWinner?: boolean;
  readonly onClose: () => void;
  readonly onSelectWinner?: (
    batchId: string,
    candidate: GalleryCandidateItem,
    reasons: readonly PreferenceReasonCode[],
  ) => void | Promise<void>;
  readonly onSetAnchor?: (batch: GalleryBatchItem, candidate: GalleryCandidateItem) => void;
  readonly onDownloadCandidate?: (batch: GalleryBatchItem, candidate: GalleryCandidateItem) => void;
  readonly className?: string;
}
