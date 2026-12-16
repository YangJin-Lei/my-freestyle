import "./studio-gallery.css";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../../lib/i18n";
import {
  canPromoteToAnchor,
  formatScoreMetric,
  isCandidateObjectivelyStabler,
  isCandidateWinner,
  isVideoCandidate,
  resolveHemAlignmentScore,
  resolveInitialFocusIndex,
  resolveLightboxMode,
  triggerCandidateDownload,
} from "./galleryUtils";
import {
  type GalleryBatchItem,
  type GalleryCandidateItem,
  PREFERENCE_REASON_CODES,
  type PreferenceReasonCode,
  type StudioABLightboxProps,
} from "./types";

type ZoomLevel = 1 | 1.5 | 2;

const ZOOM_LEVELS: readonly ZoomLevel[] = [1, 1.5, 2];

function reasonTranslationKey(code: PreferenceReasonCode) {
  switch (code) {
    case "better_fit":
      return "reason.better_fit" as const;
    case "accurate_length":
      return "reason.accurate_length" as const;
    case "better_face":
      return "reason.better_face" as const;
    case "better_texture":
      return "reason.better_texture" as const;
    case "natural_pose":
      return "reason.natural_pose" as const;
    case "better_lighting":
      return "reason.better_lighting" as const;
  }
}

export function StudioABLightbox(props: StudioABLightboxProps) {
  const { t } = useI18n();
  const [focusIndex, setFocusIndex] = useState<number>(() =>
    resolveInitialFocusIndex(props.batch, props.initialFocusIndex),
  );
  const [zoom, setZoom] = useState<ZoomLevel>(1);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [selectedReasons, setSelectedReasons] = useState<PreferenceReasonCode[]>(() =>
    props.batch?.winnerReasons ? [...props.batch.winnerReasons] : [],
  );
  const dragOriginRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  useEffect(() => {
    if (!props.open || !props.batch) {
      return;
    }
    setFocusIndex(resolveInitialFocusIndex(props.batch, props.initialFocusIndex));
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSelectedReasons(props.batch.winnerReasons ? [...props.batch.winnerReasons] : []);
  }, [props.open, props.batch, props.initialFocusIndex]);

  const candidateCount = props.batch?.candidates.length ?? 0;

  useEffect(() => {
    if (!props.open) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        props.onClose();
        return;
      }
      if (event.key === "1" && candidateCount >= 1) {
        setFocusIndex(0);
      } else if (event.key === "2" && candidateCount >= 2) {
        setFocusIndex(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.open, props.onClose, candidateCount]);

  if (!props.open || !props.batch) {
    return null;
  }

  const batch: GalleryBatchItem = props.batch;
  const mode = resolveLightboxMode(batch);
  const candidates = batch.candidates;
  const safeFocusIndex = focusIndex >= 0 && focusIndex < candidates.length ? focusIndex : 0;
  const activeCandidate = candidates[safeFocusIndex] ?? candidates[0];
  const candidateA = candidates[0];
  const candidateB = candidates[1];

  const showAnchorAction = canPromoteToAnchor(batch) && Boolean(activeCandidate);
  const isAnchorActive = Boolean(
    activeCandidate &&
      props.activeAnchorAssetId &&
      props.activeAnchorAssetId === activeCandidate.assetId,
  );

  const handleSetZoom = (nextZoom: ZoomLevel) => {
    setZoom(nextZoom);
    if (nextZoom === 1) {
      setPan({ x: 0, y: 0 });
    }
  };

  const handleToggleReason = (code: PreferenceReasonCode) => {
    setSelectedReasons((prev) =>
      prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code],
    );
  };

  const handleSelectCandidateWinner = (candidate: GalleryCandidateItem, index: number) => {
    setFocusIndex(index);
    void props.onSelectWinner?.(batch.batchId, candidate, selectedReasons);
  };

  const handlePanStart = (event: ReactPointerEvent<HTMLElement>) => {
    if (zoom <= 1) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOriginRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
  };

  const handlePanMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (!dragOriginRef.current || zoom <= 1) {
      return;
    }
    const maxOffset = zoom === 2 ? 180 : 110;
    const dx = event.clientX - dragOriginRef.current.startX;
    const dy = event.clientY - dragOriginRef.current.startY;
    setPan({
      x: Math.max(-maxOffset, Math.min(maxOffset, dragOriginRef.current.originX + dx)),
      y: Math.max(-maxOffset, Math.min(maxOffset, dragOriginRef.current.originY + dy)),
    });
  };

  const handlePanEnd = () => {
    dragOriginRef.current = null;
  };

  const renderObjectiveSummary = (candidate: GalleryCandidateItem) => {
    const score = candidate.objectiveScore;
    if (!score) {
      return null;
    }
    const hemScore = resolveHemAlignmentScore(score);
    const verdictKey =
      score.verdict === "stable"
        ? "score.verdictStable"
        : score.verdict === "acceptable"
          ? "score.verdictAcceptable"
          : "score.verdictDriftWarning";

    return (
      <section className="sl-score-bar" aria-label={t("score.overall")}>
        <div className="sl-score-metrics">
          <div className="sl-score-chip">
            <span className="sl-score-label">{t("score.overall")}</span>
            <strong className="sl-score-value">{formatScoreMetric(score.overall)}</strong>
          </div>
          <div className="sl-score-chip">
            <span className="sl-score-label">{t("score.faceStability")}</span>
            <strong className="sl-score-value">{formatScoreMetric(score.faceStability)}</strong>
          </div>
          <div className="sl-score-chip">
            <span className="sl-score-label">{t("score.backgroundStability")}</span>
            <strong className="sl-score-value">
              {formatScoreMetric(score.backgroundStability)}
            </strong>
          </div>
          {hemScore !== undefined && (
            <div className="sl-score-chip">
              <span className="sl-score-label">{t("score.hemAlignment")}</span>
              <strong className="sl-score-value">{formatScoreMetric(hemScore)}</strong>
            </div>
          )}
        </div>
        <span className={`sl-verdict-tag verdict-${score.verdict}`}>{t(verdictKey)}</span>
      </section>
    );
  };

  const renderCandidatePanel = (
    candidate: GalleryCandidateItem,
    index: number,
    isSingleMode: boolean,
  ) => {
    const isFocused = safeFocusIndex === index;
    const isWinner = isCandidateWinner(batch, candidate);
    const isStabler = isCandidateObjectivelyStabler(batch, candidate);
    const isVideo = isVideoCandidate(candidate);

    return (
      <section
        key={`${batch.batchId}-${candidate.assetId}-${candidate.variantIndex}`}
        className={[
          "sl-candidate-col",
          isSingleMode ? "is-single" : "is-ab",
          isFocused && !isSingleMode ? "focused" : "",
          isWinner ? "winner" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        data-candidate-label={candidate.label}
      >
        <div className="sl-col-head">
          <div className="sl-col-head-left">
            {!isSingleMode ? (
              <button
                type="button"
                className={isFocused ? "sl-focus-btn active" : "sl-focus-btn"}
                onClick={() => setFocusIndex(index)}
                aria-pressed={isFocused}
              >
                {t("lightbox.optionHeader", { label: candidate.label })}
              </button>
            ) : (
              <span className="sl-single-tag">{t("lightbox.singleModeTag")}</span>
            )}
            {candidate.specLabel && <span className="sl-spec-pill">{candidate.specLabel}</span>}
          </div>

          <div className="sl-col-head-badges">
            {isStabler && <span className="sl-pill-stabler">{t("lightbox.stablerTag")}</span>}
            {isWinner && <span className="sl-pill-winner">✓ {t("lightbox.winnerTag")}</span>}
            {!isSingleMode && isFocused && (
              <span className="sl-pill-focused">{t("lightbox.focusedOption")}</span>
            )}
          </div>
        </div>

        <figure
          className={zoom > 1 && !isVideo ? "sl-media-viewport zoomable" : "sl-media-viewport"}
          onPointerDown={isVideo ? undefined : handlePanStart}
          onPointerMove={isVideo ? undefined : handlePanMove}
          onPointerUp={isVideo ? undefined : handlePanEnd}
          onPointerCancel={isVideo ? undefined : handlePanEnd}
        >
          {isVideo ? (
            <div className="sl-video-wrap">
              <video
                className="sl-media-video"
                src={candidate.url}
                autoPlay
                loop
                muted
                playsInline
                controls
              />
              <span className="sl-video-hint">{t("lightbox.videoPlaybackHint")}</span>
            </div>
          ) : (
            <img
              className="sl-media-img"
              src={candidate.url}
              alt={`${batch.title} (${candidate.label})`}
              draggable={false}
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              }}
            />
          )}
        </figure>

        {renderObjectiveSummary(candidate)}
      </section>
    );
  };

  const rootClasses = ["studio-lightbox-root", `theme-${props.theme}`, props.className ?? ""]
    .filter(Boolean)
    .join(" ");

  const hasVideoOnly = Boolean(activeCandidate && isVideoCandidate(activeCandidate));

  return (
    <div
      className={rootClasses}
      role="dialog"
      aria-modal="true"
      aria-label={t("lightbox.ariaLabel")}
    >
      <header className="sl-topbar">
        <div className="sl-topbar-left">
          <h2 className="sl-title">{batch.title}</h2>
          <div className="sl-shortcuts">
            {mode === "ab" && <span className="sl-kbd-hint">{t("lightbox.focusHint")}</span>}
            <span className="sl-kbd-hint">{t("lightbox.closeHint")}</span>
          </div>
        </div>

        <div className="sl-topbar-right">
          {!hasVideoOnly && (
            <fieldset className="sl-zoom-group" aria-label={t("lightbox.zoomLabel")}>
              <span className="sl-zoom-label">{t("lightbox.zoomLabel")}</span>
              <div className="sl-zoom-seg">
                {ZOOM_LEVELS.map((level) => {
                  const labelKey =
                    level === 1
                      ? "lightbox.zoom1x"
                      : level === 1.5
                        ? "lightbox.zoom1_5x"
                        : "lightbox.zoom2x";
                  return (
                    <button
                      key={level}
                      type="button"
                      className={zoom === level ? "sl-zoom-btn active" : "sl-zoom-btn"}
                      aria-pressed={zoom === level}
                      onClick={() => handleSetZoom(level)}
                    >
                      {t(labelKey)}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          <button type="button" className="sl-close-btn" onClick={props.onClose}>
            {t("lightbox.close")}
          </button>
        </div>
      </header>

      <div className="sl-stage-body">
        {candidates.length === 0 ? (
          <div className="sl-empty-media">{t("lightbox.noPreviewMedia")}</div>
        ) : mode === "ab" && candidateA && candidateB ? (
          <div className="sl-ab-grid">
            {renderCandidatePanel(candidateA, 0, false)}
            {renderCandidatePanel(candidateB, 1, false)}
          </div>
        ) : activeCandidate ? (
          <div className="sl-single-wrap">
            {renderCandidatePanel(activeCandidate, safeFocusIndex, true)}
          </div>
        ) : null}
      </div>

      <footer className="sl-bottom-bar">
        {mode === "ab" && candidateA && candidateB ? (
          <div className="sl-reasons-panel">
            <span className="sl-reasons-title">{t("lightbox.reasonsTitle")}</span>
            <div className="sl-reasons-chips">
              {PREFERENCE_REASON_CODES.map((code) => {
                const active = selectedReasons.includes(code);
                return (
                  <button
                    key={code}
                    type="button"
                    className={active ? "sl-reason-chip active" : "sl-reason-chip"}
                    aria-pressed={active}
                    onClick={() => handleToggleReason(code)}
                  >
                    {t(reasonTranslationKey(code))}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="sl-reasons-panel">
            <span className="sl-reasons-title">{t("lightbox.singleModeTag")}</span>
          </div>
        )}

        <div className="sl-action-buttons">
          {mode === "ab" && candidateA && candidateB && (
            <div className="sl-choice-pair">
              <button
                type="button"
                className={
                  isCandidateWinner(batch, candidateA) ? "sl-choice-btn active" : "sl-choice-btn"
                }
                disabled={props.submittingWinner}
                onClick={() => handleSelectCandidateWinner(candidateA, 0)}
              >
                {isCandidateWinner(batch, candidateA)
                  ? t("lightbox.selectedOptionA")
                  : t("lightbox.selectOptionA")}
              </button>
              <button
                type="button"
                className={
                  isCandidateWinner(batch, candidateB) ? "sl-choice-btn active" : "sl-choice-btn"
                }
                disabled={props.submittingWinner}
                onClick={() => handleSelectCandidateWinner(candidateB, 1)}
              >
                {isCandidateWinner(batch, candidateB)
                  ? t("lightbox.selectedOptionB")
                  : t("lightbox.selectOptionB")}
              </button>
            </div>
          )}

          {showAnchorAction && activeCandidate && (
            <button
              type="button"
              className={isAnchorActive ? "sl-anchor-btn active" : "sl-anchor-btn"}
              disabled={isAnchorActive}
              onClick={() => props.onSetAnchor?.(batch, activeCandidate)}
            >
              {isAnchorActive ? t("lightbox.anchorActive") : t("lightbox.setAsStageAnchor")}
            </button>
          )}

          {activeCandidate && (
            <button
              type="button"
              className="sl-download-btn"
              onClick={() =>
                props.onDownloadCandidate
                  ? props.onDownloadCandidate(batch, activeCandidate)
                  : triggerCandidateDownload(activeCandidate, batch.title)
              }
            >
              {t("gallery.downloadOriginal")}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
