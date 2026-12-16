import type {
  GalleryBatchItem,
  GalleryCandidateItem,
  GalleryFilterTab,
  GalleryObjectiveScore,
  GalleryStage,
} from "./types";

export function matchesStageFilter(stage: GalleryStage, filter: GalleryFilterTab): boolean {
  switch (filter) {
    case "all":
      return true;
    case "stage1":
      return stage === "apparel" || stage === "outfit";
    case "stage2":
      return stage === "pose";
    case "stage3":
      return stage === "motion";
  }
}

export function isAbComparisonBatch(batch: GalleryBatchItem): boolean {
  return batch.candidates.length >= 2;
}

export function filterGalleryBatches(
  batches: readonly GalleryBatchItem[],
  filter: GalleryFilterTab,
  abOnly: boolean,
): GalleryBatchItem[] {
  return batches.filter((batch) => {
    if (!matchesStageFilter(batch.stage, filter)) {
      return false;
    }
    if (abOnly && !isAbComparisonBatch(batch)) {
      return false;
    }
    return true;
  });
}

/**
 * Only Stage 1 succeeded outputs (single apparel try-on or full outfit composition)
 * can be promoted to the main fitting mirror anchor. Stage 2 poses and Stage 3 motion
 * clips are derived views and must never overwrite the Stage 1 anchor.
 */
export function canPromoteToAnchor(batch: GalleryBatchItem): boolean {
  return (
    batch.status === "succeeded" &&
    (batch.stage === "apparel" || batch.stage === "outfit") &&
    batch.candidates.length > 0
  );
}

export function isVideoCandidate(candidate: GalleryCandidateItem): boolean {
  if (candidate.isVideo) {
    return true;
  }
  if (candidate.mime.toLowerCase().startsWith("video/")) {
    return true;
  }
  return /\.(mp4|webm|mov)(\?.*)?$/i.test(candidate.url);
}

export function isCandidateWinner(
  batch: GalleryBatchItem,
  candidate: GalleryCandidateItem,
): boolean {
  return Boolean(batch.winnerAssetId && batch.winnerAssetId === candidate.assetId);
}

export function isCandidateObjectivelyStabler(
  batch: GalleryBatchItem,
  candidate: GalleryCandidateItem,
): boolean {
  if (candidate.objectiveScore?.badge === "objectively_stabler") {
    return true;
  }
  return (
    batch.recommendedVariantIndex !== undefined &&
    batch.recommendedVariantIndex === candidate.variantIndex
  );
}

export function resolvePrimaryCandidate(batch: GalleryBatchItem): GalleryCandidateItem | undefined {
  if (batch.candidates.length === 0) {
    return undefined;
  }
  if (batch.winnerAssetId) {
    const winner = batch.candidates.find((item) => item.assetId === batch.winnerAssetId);
    if (winner) {
      return winner;
    }
  }
  if (batch.recommendedVariantIndex !== undefined) {
    const recommended = batch.candidates.find(
      (item) => item.variantIndex === batch.recommendedVariantIndex,
    );
    if (recommended) {
      return recommended;
    }
  }
  return batch.candidates[0];
}

export function resolveInitialFocusIndex(
  batch: GalleryBatchItem | null,
  explicitIndex?: number,
): number {
  if (!batch || batch.candidates.length === 0) {
    return 0;
  }
  if (
    explicitIndex !== undefined &&
    explicitIndex >= 0 &&
    explicitIndex < batch.candidates.length
  ) {
    return explicitIndex;
  }
  if (batch.winnerAssetId) {
    const winnerIdx = batch.candidates.findIndex((item) => item.assetId === batch.winnerAssetId);
    if (winnerIdx >= 0) {
      return winnerIdx;
    }
  }
  if (batch.recommendedVariantIndex !== undefined) {
    const recIdx = batch.candidates.findIndex(
      (item) => item.variantIndex === batch.recommendedVariantIndex,
    );
    if (recIdx >= 0) {
      return recIdx;
    }
  }
  return 0;
}

export function resolveLightboxMode(batch: GalleryBatchItem): "ab" | "single" {
  if (batch.stage === "motion" || batch.candidates.length <= 1) {
    return "single";
  }
  if (batch.candidates.every((item) => isVideoCandidate(item))) {
    return "single";
  }
  return "ab";
}

export function formatScoreMetric(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const normalized = value >= 0 && value <= 1 ? value * 100 : value;
  return String(Math.round(normalized));
}

export function resolveHemAlignmentScore(score: GalleryObjectiveScore): number | undefined {
  return score.hemAlignment ?? score.garmentCoverageScore;
}

export function formatGalleryTimestamp(createdAt: string | number, locale: string): string {
  const date = typeof createdAt === "number" ? new Date(createdAt) : new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return typeof createdAt === "string" ? createdAt : "";
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(5, 16).replace("T", " ");
  }
}

export function triggerCandidateDownload(candidate: GalleryCandidateItem, title?: string): void {
  if (typeof document === "undefined") {
    return;
  }
  const ext = candidate.mime.split("/")[1]?.split(";")[0] ?? "png";
  const safeName = (title || `output-${candidate.label}`).replace(
    /[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g,
    "-",
  );
  const link = document.createElement("a");
  link.href = candidate.url;
  link.download = `${safeName}-${candidate.label}.${ext}`;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
