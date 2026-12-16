import { useEffect, useMemo } from "react";
import { assetUrl, type PreferenceReasonCode, type PreviewCandidateItem } from "../../../api";
import { useI18n } from "../../../lib/i18n";
import type { StudioOutputBatchRecord } from "../../../lib/studioStore";
import { StudioABLightbox } from "./StudioABLightbox";
import { StudioOutputsGallery } from "./StudioOutputsGallery";
import type { GalleryBatchItem, GalleryCandidateItem, GalleryTheme } from "./types";

function toPreviewCandidateFallback(candidate: GalleryCandidateItem): PreviewCandidateItem {
  return {
    variantIndex: candidate.variantIndex,
    label: candidate.label,
    specLabel: candidate.specLabel,
    assetId: candidate.assetId,
    url: candidate.url,
    mime: candidate.mime,
    cached: candidate.cached,
    width: candidate.width,
    height: candidate.height,
    objectiveScore: candidate.objectiveScore
      ? {
          ...candidate.objectiveScore,
          notes: [...candidate.objectiveScore.notes],
        }
      : undefined,
  };
}

function resolveCandidate(
  batches: readonly StudioOutputBatchRecord[],
  batchId: string,
  candidate: GalleryCandidateItem,
): PreviewCandidateItem {
  const batch = batches.find((item) => item.batchId === batchId);
  const found =
    batch?.candidates.find(
      (item) => item.assetId === candidate.assetId && item.variantIndex === candidate.variantIndex,
    ) ?? batch?.candidates.find((item) => item.assetId === candidate.assetId);
  return found ?? toPreviewCandidateFallback(candidate);
}

export function toGalleryBatchItem(batch: StudioOutputBatchRecord): GalleryBatchItem {
  const candidates: GalleryCandidateItem[] = batch.candidates.map((cand, idx) => {
    const mime = cand.mime ?? batch.meta.mime ?? "image/png";
    const variantIndex = cand.variantIndex ?? idx;
    const label: "A" | "B" = cand.label === "B" || variantIndex === 1 ? "B" : "A";
    return {
      variantIndex,
      label,
      specLabel: cand.specLabel,
      assetId: cand.assetId,
      url: cand.url || assetUrl(cand.assetId),
      mime,
      cached: Boolean(cand.cached ?? batch.meta.cached),
      width: cand.width,
      height: cand.height,
      objectiveScore: cand.objectiveScore,
      isVideo: mime.toLowerCase().startsWith("video/"),
    };
  });

  return {
    batchId: batch.batchId,
    stage: batch.stage,
    title: batch.title,
    createdAt: batch.createdAt,
    status: batch.status === "unavailable" ? "failed" : batch.status,
    progress: batch.progress,
    candidates,
    recommendedVariantIndex: batch.recommendedVariantIndex,
    evaluatorStatus: batch.evaluatorStatus,
    winnerAssetId: batch.winnerAssetId,
    winnerReasons: batch.winnerReasons,
    errorMessage: batch.meta.errorMessage,
  };
}

export interface StudioOutputsModalProps {
  readonly open: boolean;
  readonly theme: GalleryTheme;
  readonly batches: readonly StudioOutputBatchRecord[];
  readonly activeLightboxBatchId?: string;
  readonly initialFocusIndex?: number;
  readonly activeAnchorAssetId?: string;
  readonly submittingWinner?: boolean;
  readonly onCloseGallery: () => void;
  readonly onOpenLightbox: (batchId: string, initialCandidateIndex?: number) => void;
  readonly onCloseLightbox: () => void;
  readonly onSetAnchor: (batchId: string, candidate: PreviewCandidateItem) => void;
  readonly onSelectWinner: (
    batchId: string,
    candidate: PreviewCandidateItem,
    reasons: readonly PreferenceReasonCode[],
  ) => void | Promise<void>;
  readonly onDeleteBatch: (batchId: string) => void;
}

export function StudioOutputsModal(props: StudioOutputsModalProps) {
  const { t } = useI18n();
  const galleryBatches = useMemo(() => props.batches.map(toGalleryBatchItem), [props.batches]);
  const activeBatch = useMemo(
    () =>
      props.activeLightboxBatchId
        ? galleryBatches.find((item) => item.batchId === props.activeLightboxBatchId)
        : undefined,
    [galleryBatches, props.activeLightboxBatchId],
  );

  useEffect(() => {
    if (!props.open || activeBatch) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        props.onCloseGallery();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.open, activeBatch, props.onCloseGallery]);

  if (!props.open && !activeBatch) {
    return null;
  }

  return (
    <>
      {props.open && (
        <div
          className={`studio-gallery-overlay theme-${props.theme}`}
          role="dialog"
          aria-modal="true"
          aria-label={t("gallery.title")}
        >
          <div className="studio-gallery-shell">
            <button
              type="button"
              className="studio-gallery-close"
              onClick={props.onCloseGallery}
              aria-label={t("common.close")}
              title={t("lightbox.closeHint")}
            >
              × {t("common.close")}
            </button>
            <StudioOutputsGallery
              theme={props.theme}
              batches={galleryBatches}
              activeAnchorAssetId={props.activeAnchorAssetId}
              onOpenLightbox={(batch, initialIdx) =>
                props.onOpenLightbox(batch.batchId, initialIdx)
              }
              onSetAnchor={(batch, candidate) =>
                props.onSetAnchor(
                  batch.batchId,
                  resolveCandidate(props.batches, batch.batchId, candidate),
                )
              }
              onDeleteBatch={props.onDeleteBatch}
            />
          </div>
        </div>
      )}

      <StudioABLightbox
        theme={props.theme}
        open={Boolean(activeBatch)}
        batch={activeBatch ?? null}
        initialFocusIndex={props.initialFocusIndex}
        activeAnchorAssetId={props.activeAnchorAssetId}
        submittingWinner={props.submittingWinner}
        onClose={props.onCloseLightbox}
        onSelectWinner={(batchId, candidate, reasons) =>
          props.onSelectWinner(
            batchId,
            resolveCandidate(props.batches, batchId, candidate),
            reasons,
          )
        }
        onSetAnchor={(batch, candidate) =>
          props.onSetAnchor(
            batch.batchId,
            resolveCandidate(props.batches, batch.batchId, candidate),
          )
        }
      />
    </>
  );
}
