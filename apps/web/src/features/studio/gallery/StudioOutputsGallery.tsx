import "./studio-gallery.css";
import { useState } from "react";
import { useI18n } from "../../../lib/i18n";
import {
  canPromoteToAnchor,
  filterGalleryBatches,
  formatGalleryTimestamp,
  isAbComparisonBatch,
  isCandidateObjectivelyStabler,
  isCandidateWinner,
  isVideoCandidate,
  resolvePrimaryCandidate,
  triggerCandidateDownload,
} from "./galleryUtils";
import type {
  GalleryBatchItem,
  GalleryCandidateItem,
  GalleryFilterTab,
  GalleryStage,
  StudioOutputsGalleryProps,
} from "./types";

function stageLabelKey(stage: GalleryStage) {
  switch (stage) {
    case "apparel":
      return "gallery.stageApparel" as const;
    case "outfit":
      return "gallery.stageOutfit" as const;
    case "pose":
      return "gallery.stagePose" as const;
    case "motion":
      return "gallery.stageMotion" as const;
  }
}

export function StudioOutputsGallery(props: StudioOutputsGalleryProps) {
  const { locale, t, translateError } = useI18n();
  const [internalFilter, setInternalFilter] = useState<GalleryFilterTab>(
    props.defaultFilter ?? "all",
  );
  const [internalAbOnly, setInternalAbOnly] = useState<boolean>(props.defaultAbOnly ?? false);

  const activeFilter = props.activeFilter ?? internalFilter;
  const abOnly = props.abOnly ?? internalAbOnly;

  const handleSelectFilter = (next: GalleryFilterTab) => {
    if (props.activeFilter === undefined) {
      setInternalFilter(next);
    }
    props.onChangeFilter?.(next);
  };

  const handleToggleAbOnly = () => {
    const next = !abOnly;
    if (props.abOnly === undefined) {
      setInternalAbOnly(next);
    }
    props.onChangeAbOnly?.(next);
  };

  const filteredBatches = filterGalleryBatches(props.batches, activeFilter, abOnly);
  const isFiltered = activeFilter !== "all" || abOnly;

  const rootClasses = ["studio-gallery-root", `theme-${props.theme}`, props.className ?? ""]
    .filter(Boolean)
    .join(" ");

  const filterTabs: ReadonlyArray<{ id: GalleryFilterTab; label: string }> = [
    { id: "all", label: t("gallery.filterAll") },
    { id: "stage1", label: t("gallery.filterStage1") },
    { id: "stage2", label: t("gallery.filterStage2") },
    { id: "stage3", label: t("gallery.filterStage3") },
  ];

  const handleDownload = (batch: GalleryBatchItem, candidate: GalleryCandidateItem) => {
    if (props.onDownloadCandidate) {
      props.onDownloadCandidate(batch, candidate);
      return;
    }
    triggerCandidateDownload(candidate, batch.title);
  };

  const renderCandidateTile = (
    batch: GalleryBatchItem,
    candidate: GalleryCandidateItem,
    index: number,
    isSplit: boolean,
  ) => {
    const winner = isCandidateWinner(batch, candidate);
    const stabler = isCandidateObjectivelyStabler(batch, candidate);
    const isVideo = isVideoCandidate(candidate);
    const isAnchor = Boolean(
      props.activeAnchorAssetId && props.activeAnchorAssetId === candidate.assetId,
    );

    return (
      <button
        key={`${batch.batchId}-${candidate.assetId}-${candidate.variantIndex}`}
        type="button"
        className={[
          "sg-media-tile",
          isSplit ? "is-split" : "is-single",
          winner ? "is-winner" : "",
          isAnchor ? "is-anchor" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onClick={() => props.onOpenLightbox(batch, index)}
        aria-label={`${batch.title} - ${t("lightbox.optionHeader", { label: candidate.label })}`}
      >
        {isVideo ? (
          <video
            className="sg-media-asset"
            src={candidate.url}
            muted
            loop
            playsInline
            preload="metadata"
          />
        ) : (
          <img
            className="sg-media-asset"
            src={candidate.url}
            alt={`${batch.title} (${candidate.label})`}
            loading="lazy"
          />
        )}

        <div className="sg-tile-badges-top">
          <span className="sg-badge-ab">
            {candidate.label === "A" ? t("gallery.candidateLabelA") : t("gallery.candidateLabelB")}
          </span>
          {stabler && <span className="sg-badge-stabler">{t("gallery.recommendedBadge")}</span>}
        </div>

        <div className="sg-tile-badges-bottom">
          {winner && <span className="sg-badge-winner">✓ {t("gallery.winnerBadge")}</span>}
          {isVideo && <span className="sg-badge-video">▶ {t("gallery.videoBadge")}</span>}
          {!isVideo && candidate.cached && (
            <span className="sg-badge-cached">{t("gallery.cachedBadge")}</span>
          )}
        </div>
      </button>
    );
  };

  return (
    <section className={rootClasses} aria-label={t("gallery.title")}>
      <header className="sg-header">
        <div className="sg-title-row">
          <div className="sg-title-copy">
            <h2 className="sg-title">{t("gallery.title")}</h2>
            <span className="sg-subtitle">{t("gallery.subtitle")}</span>
          </div>
          <span className="sg-count-pill">
            {isFiltered
              ? t("gallery.filteredCount", {
                  visible: filteredBatches.length,
                  total: props.batches.length,
                })
              : t("gallery.batchCount", { count: props.batches.length })}
          </span>
        </div>

        <div className="sg-filter-bar">
          <div className="sg-filter-pills" role="tablist" aria-label={t("gallery.title")}>
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeFilter === tab.id}
                className={activeFilter === tab.id ? "sg-pill active" : "sg-pill"}
                onClick={() => handleSelectFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={abOnly ? "sg-pill sg-ab-toggle active" : "sg-pill sg-ab-toggle"}
            aria-pressed={abOnly}
            onClick={handleToggleAbOnly}
          >
            <span className="sg-ab-dot" aria-hidden="true" />
            <span>{t("gallery.filterAbOnly")}</span>
          </button>
        </div>
      </header>

      {filteredBatches.length === 0 ? (
        <div className="sg-empty">
          <div className="sg-empty-title">{t("gallery.emptyTitle")}</div>
          <div className="sg-empty-desc">
            {props.batches.length === 0 ? t("gallery.emptyDesc") : t("gallery.emptyFilteredDesc")}
          </div>
        </div>
      ) : (
        <div className="sg-grid">
          {filteredBatches.map((batch) => {
            const primaryCandidate = resolvePrimaryCandidate(batch);
            const showAnchorButton = canPromoteToAnchor(batch) && Boolean(primaryCandidate);
            const isActiveAnchor = Boolean(
              primaryCandidate &&
                props.activeAnchorAssetId &&
                props.activeAnchorAssetId === primaryCandidate.assetId,
            );
            const isAb = isAbComparisonBatch(batch);
            const progressPct =
              batch.progress !== undefined
                ? Math.max(0, Math.min(100, Math.round(batch.progress)))
                : undefined;

            return (
              <article
                key={batch.batchId}
                className={`sg-card status-${batch.status}`}
                data-batch-id={batch.batchId}
                data-stage={batch.stage}
              >
                {batch.status === "running" && (
                  <div className="sg-skeleton-stage" aria-live="polite">
                    <div className="sg-skeleton-scan" aria-hidden="true" />
                    <div className="sg-skeleton-meta">
                      <span className="sg-status-pill running">{t("gallery.statusRunning")}</span>
                      {progressPct !== undefined && (
                        <span className="sg-progress-text">
                          {t("gallery.runningProgress", { percent: progressPct })}
                        </span>
                      )}
                    </div>
                    <span className="sg-skeleton-hint">{t("gallery.runningSkeletonLabel")}</span>
                    {progressPct !== undefined && (
                      <div className="sg-progress-track" aria-hidden="true">
                        <div className="sg-progress-fill" style={{ width: `${progressPct}%` }} />
                      </div>
                    )}
                  </div>
                )}

                {batch.status === "failed" && (
                  <div className="sg-failed-stage" role="alert">
                    <span className="sg-status-pill failed">{t("gallery.statusFailed")}</span>
                    <p className="sg-failed-msg">
                      {batch.errorMessage
                        ? translateError(batch.errorMessage)
                        : t("gallery.failedFallback")}
                    </p>
                  </div>
                )}

                {batch.status === "succeeded" && (
                  <div className={isAb ? "sg-media-wrap is-diptych" : "sg-media-wrap"}>
                    {batch.candidates
                      .slice(0, 2)
                      .map((candidate, index) =>
                        renderCandidateTile(batch, candidate, index, isAb),
                      )}
                  </div>
                )}

                <div className="sg-card-body">
                  <div className="sg-meta-row">
                    <span className="sg-stage-tag">{t(stageLabelKey(batch.stage))}</span>
                    <time className="sg-time">
                      {formatGalleryTimestamp(batch.createdAt, locale)}
                    </time>
                  </div>

                  <h3 className="sg-card-title" title={batch.title}>
                    {batch.title}
                  </h3>

                  {isAb && batch.candidates.some((c) => Boolean(c.specLabel)) && (
                    <div className="sg-spec-line">
                      {batch.candidates
                        .slice(0, 2)
                        .map((c) => `${c.label}: ${c.specLabel ?? "—"}`)
                        .join(" · ")}
                    </div>
                  )}

                  <div className="sg-actions">
                    {batch.status === "succeeded" && primaryCandidate && (
                      <>
                        <button
                          type="button"
                          className="sg-btn primary"
                          onClick={() => props.onOpenLightbox(batch)}
                        >
                          {isAb ? t("gallery.openLightbox") : t("gallery.inspectResult")}
                        </button>

                        {showAnchorButton && primaryCandidate && (
                          <button
                            type="button"
                            className={isActiveAnchor ? "sg-btn anchor active" : "sg-btn anchor"}
                            disabled={isActiveAnchor}
                            onClick={() => props.onSetAnchor?.(batch, primaryCandidate)}
                          >
                            {isActiveAnchor ? t("gallery.alreadyAnchor") : t("gallery.setAsAnchor")}
                          </button>
                        )}

                        <button
                          type="button"
                          className="sg-btn"
                          onClick={() => handleDownload(batch, primaryCandidate)}
                        >
                          {t("gallery.downloadOriginal")}
                        </button>
                      </>
                    )}

                    {props.onDeleteBatch && (
                      <button
                        type="button"
                        className="sg-btn danger"
                        onClick={() => props.onDeleteBatch?.(batch.batchId)}
                      >
                        {t("gallery.deleteBatch")}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
