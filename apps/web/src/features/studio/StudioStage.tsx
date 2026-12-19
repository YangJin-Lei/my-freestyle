import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n";
import { isLowResolutionDimensions } from "../../lib/image";
import { type BodyPhotoAnchors, clamp01, type ProportionResult } from "../../lib/proportion";
import type { OverlayDragPayload, StudioOverlayLayer } from "./overlay/overlayTypes";
import { StudioOverlayCanvas } from "./overlay/StudioOverlayCanvas";
import { isSamePoseStageView } from "./studioPayloads";
import type {
  StudioFraming,
  StudioHotspotItem,
  StudioStageTransition,
  StudioStageView,
  StudioToastState,
} from "./types";

export interface StudioStageProps {
  readonly stageView: StudioStageView;
  readonly framing: StudioFraming;
  readonly currentImageUrl?: string;
  readonly isVideoView?: boolean;
  readonly previousWipeUrl?: string;
  readonly wipeToken: number;
  readonly transition: StudioStageTransition;
  readonly subjectPhotoUrl?: string;
  readonly shouldMultiplyBlend?: boolean;
  readonly compareOriginal: boolean;
  readonly showGuides: boolean;
  readonly proportion?: ProportionResult;
  readonly calibrationOpen: boolean;
  readonly calFraming: "full_body" | "half_body";
  readonly anchors: BodyPhotoAnchors;
  readonly onChangeAnchors: (next: BodyPhotoAnchors) => void;
  readonly hotspots: readonly StudioHotspotItem[];
  readonly onHotspotClick: (item: StudioHotspotItem) => void;
  readonly pendingLabel?: string;
  readonly toast?: StudioToastState;
  readonly onEmptyUploadClick: () => void;
  readonly subjectDimensions?: { readonly width: number; readonly height: number };
  readonly overlayLayers: readonly StudioOverlayLayer[];
  readonly activeOverlayLayerId?: string;
  readonly overlayVisible: boolean;
  readonly onSelectOverlayLayer: (id: string | undefined) => void;
  readonly onUpdateOverlayLayer: (
    id: string,
    patch: Partial<
      Pick<StudioOverlayLayer, "offsetXNorm" | "offsetYNorm" | "scaleX" | "scaleY" | "opacity">
    >,
  ) => void;
  readonly onResetOverlayLayer: (id: string) => void;
  readonly onBringOverlayForward: (id: string) => void;
  readonly onSendOverlayBackward: (id: string) => void;
  readonly onRemoveOverlayLayer: (id: string) => void;
  readonly onDropOverlayPayload: (payload: OverlayDragPayload) => void;
  readonly onDropOverlayFile: (file: File) => void;
}

type DragLineKey =
  | "headTopY"
  | "footBottomY"
  | "shoulderY"
  | "hipY"
  | "shoulderLeftX"
  | "shoulderRightX";

export function StudioStage(props: StudioStageProps) {
  const { t } = useI18n();
  const frameRef = useRef<HTMLDivElement>(null);
  const stageImgRef = useRef<HTMLImageElement>(null);
  const [subjectDims, setSubjectDims] = useState<{ width: number; height: number }>();
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [dragLine, setDragLine] = useState<{ key: DragLineKey; axis: "x" | "y" } | null>(null);
  const [wipeActive, setWipeActive] = useState(false);

  const activeUrl = props.currentImageUrl;
  const resultReady = Boolean(activeUrl && loadedUrl === activeUrl);

  useEffect(() => {
    if (!props.subjectPhotoUrl) {
      setSubjectDims(undefined);
    }
  }, [props.subjectPhotoUrl]);

  useEffect(() => {
    if (props.transition === "wipe" && props.wipeToken > 0) {
      setWipeActive(true);
      const timer = window.setTimeout(() => setWipeActive(false), 1100);
      return () => window.clearTimeout(timer);
    }
    setWipeActive(false);
    return undefined;
  }, [props.transition, props.wipeToken]);

  const isLowResSubject =
    subjectDims !== undefined && isLowResolutionDimensions(subjectDims.width, subjectDims.height);

  const samePoseView = isSamePoseStageView(props.stageView);
  const showPhysicalGuides =
    props.showGuides &&
    !props.compareOriginal &&
    !props.isVideoView &&
    samePoseView &&
    resultReady &&
    Boolean(props.proportion);

  const targetBottomY = props.proportion?.anchor.bottomY;
  const outOfFrameHem = targetBottomY !== undefined && (targetBottomY < 0 || targetBottomY > 1);
  const safeBottomY =
    targetBottomY !== undefined && targetBottomY >= 0 && targetBottomY <= 1
      ? targetBottomY
      : undefined;
  const safeWaistY =
    props.proportion?.estimatedWaistY !== undefined &&
    props.proportion.estimatedWaistY >= 0 &&
    props.proportion.estimatedWaistY <= 1
      ? props.proportion.estimatedWaistY
      : undefined;

  const calGuides =
    props.calFraming === "full_body"
      ? ([
          {
            key: "headTopY",
            axis: "y",
            label: t("studio.calibration.tagHeadTop"),
            value: props.anchors.headTopY ?? 0.08,
          },
          {
            key: "footBottomY",
            axis: "y",
            label: t("studio.calibration.tagFootBottom"),
            value: props.anchors.footBottomY ?? 0.92,
          },
          {
            key: "shoulderLeftX",
            axis: "x",
            label: t("studio.calibration.tagShoulderLeft"),
            value: props.anchors.shoulderLeftX ?? 0.34,
          },
          {
            key: "shoulderRightX",
            axis: "x",
            label: t("studio.calibration.tagShoulderRight"),
            value: props.anchors.shoulderRightX ?? 0.66,
          },
        ] as const)
      : ([
          {
            key: "shoulderY",
            axis: "y",
            label: t("studio.calibration.tagShoulderLine"),
            value: props.anchors.shoulderY ?? 0.22,
          },
          {
            key: "hipY",
            axis: "y",
            label: t("studio.calibration.tagHipLine"),
            value: props.anchors.hipY ?? 0.72,
          },
          {
            key: "shoulderLeftX",
            axis: "x",
            label: t("studio.calibration.tagShoulderLeft"),
            value: props.anchors.shoulderLeftX ?? 0.3,
          },
          {
            key: "shoulderRightX",
            axis: "x",
            label: t("studio.calibration.tagShoulderRight"),
            value: props.anchors.shoulderRightX ?? 0.7,
          },
        ] as const);

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragLine || !frameRef.current) {
      return;
    }
    const rect = frameRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const norm = clamp01(
      dragLine.axis === "y"
        ? (event.clientY - rect.top) / rect.height
        : (event.clientX - rect.left) / rect.width,
    );
    props.onChangeAnchors({
      ...props.anchors,
      [dragLine.key]: Number(norm.toFixed(4)),
    });
  };

  return (
    <section className="studio-stage" aria-label={t("studio.stage.ariaLabel")}>
      {props.toast && (
        <div className={props.toast.isError ? "studio-toast error" : "studio-toast"} role="status">
          <span>{props.toast.text}</span>
          {props.toast.actionLabel && props.toast.onAction && (
            <button type="button" className="studio-toast-action" onClick={props.toast.onAction}>
              {props.toast.actionLabel}
            </button>
          )}
        </div>
      )}

      {props.pendingLabel && (
        <div className="studio-phase-banner">
          <span className="studio-phase-dot" />
          <span>{props.pendingLabel}</span>
        </div>
      )}

      <div className="studio-stage-viewport">
        {activeUrl ? (
          <div
            className={`studio-stage-figure framing-${props.framing}`}
            onPointerMove={onPointerMove}
            onPointerUp={() => setDragLine(null)}
            onPointerCancel={() => setDragLine(null)}
          >
            <div className="studio-stage-parallax">
              <div className="studio-stage-shadow" />
              <div className="studio-stage-breath">
                <div className="studio-stage-frame" ref={frameRef}>
                  {props.isVideoView ? (
                    <video
                      className="studio-stage-img"
                      src={activeUrl}
                      autoPlay
                      loop
                      muted
                      playsInline
                      controls
                    />
                  ) : (
                    <>
                      {wipeActive && props.previousWipeUrl && !props.compareOriginal && (
                        <img
                          className={
                            props.shouldMultiplyBlend
                              ? "studio-stage-img underlay soft-multiply"
                              : "studio-stage-img underlay"
                          }
                          src={props.previousWipeUrl}
                          alt={t("studio.stage.prevViewAlt")}
                        />
                      )}

                      <img
                        ref={stageImgRef}
                        key={`${activeUrl}-${props.wipeToken}`}
                        className={[
                          "studio-stage-img",
                          props.shouldMultiplyBlend ? "soft-multiply" : "",
                          wipeActive && !props.compareOriginal
                            ? "wipe-in"
                            : props.transition === "crossfade" && !props.compareOriginal
                              ? "crossfade-in"
                              : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        src={activeUrl}
                        alt={t("studio.stage.mainStageAlt")}
                        draggable={false}
                        onLoad={(event) => {
                          const target = event.currentTarget;
                          setLoadedUrl(activeUrl);
                          if (props.stageView === "subject" || props.compareOriginal) {
                            setSubjectDims({
                              width: target.naturalWidth,
                              height: target.naturalHeight,
                            });
                          }
                        }}
                      />
                    </>
                  )}

                  <div
                    id="studio-scan"
                    className={props.pendingLabel ? "looping" : wipeActive ? "once" : undefined}
                  />

                  <StudioOverlayCanvas
                    theme="vell"
                    containerRef={frameRef}
                    imgRef={stageImgRef}
                    enabled={
                      props.overlayVisible &&
                      props.stageView === "subject" &&
                      !props.isVideoView &&
                      !props.compareOriginal
                    }
                    dropEnabled={!props.isVideoView && !props.compareOriginal}
                    pointerLocked={props.calibrationOpen}
                    layers={props.overlayLayers}
                    selectedLayerId={props.activeOverlayLayerId}
                    proportion={props.proportion}
                    subjectDimensions={props.subjectDimensions ?? subjectDims}
                    onSelectLayer={props.onSelectOverlayLayer}
                    onUpdateLayer={props.onUpdateOverlayLayer}
                    onResetLayer={props.onResetOverlayLayer}
                    onBringForward={props.onBringOverlayForward}
                    onSendBackward={props.onSendOverlayBackward}
                    onRemoveLayer={props.onRemoveOverlayLayer}
                    onDropPayload={props.onDropOverlayPayload}
                    onDropFile={props.onDropOverlayFile}
                  />

                  {showPhysicalGuides && safeWaistY !== undefined && (
                    <div
                      className="studio-guide-line waist"
                      style={{ top: `${safeWaistY * 100}%` }}
                    >
                      <span className="studio-guide-tag">{t("studio.stage.guideWaist")}</span>
                    </div>
                  )}

                  {showPhysicalGuides && safeBottomY !== undefined && (
                    <div className="studio-guide-line" style={{ top: `${safeBottomY * 100}%` }}>
                      <span className="studio-guide-tag">{t("studio.stage.guideHem")}</span>
                    </div>
                  )}

                  {props.calibrationOpen &&
                    props.stageView === "subject" &&
                    !props.compareOriginal &&
                    calGuides.map((guide) => (
                      <div
                        key={guide.key}
                        className={`studio-cal-line ${guide.axis === "y" ? "horizontal" : "vertical"}`}
                        style={
                          guide.axis === "y"
                            ? { top: `${guide.value * 100}%` }
                            : { left: `${guide.value * 100}%` }
                        }
                        onPointerDown={(event) => {
                          event.preventDefault();
                          frameRef.current?.setPointerCapture(event.pointerId);
                          setDragLine({ key: guide.key, axis: guide.axis });
                        }}
                      >
                        <span className="studio-cal-tag">{guide.label}</span>
                      </div>
                    ))}

                  {props.framing === "full" &&
                    samePoseView &&
                    !props.calibrationOpen &&
                    !props.compareOriginal &&
                    !(props.overlayVisible && props.overlayLayers.some((layer) => layer.visible)) &&
                    props.hotspots.length > 0 && (
                      <div className="studio-hotspot-layer">
                        {props.hotspots.map((spot) => (
                          <button
                            key={spot.id}
                            type="button"
                            className="studio-hotspot"
                            style={{ left: `${spot.xPct}%`, top: `${spot.yPct}%` }}
                            aria-label={spot.title}
                            title={[spot.title, spot.summary, spot.detail].join(" · ")}
                            onClick={() => props.onHotspotClick(spot)}
                          >
                            <span className="studio-hotspot-dot" />
                          </button>
                        ))}
                      </div>
                    )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="studio-glass studio-stage-empty"
            onClick={props.onEmptyUploadClick}
          >
            <svg
              aria-hidden="true"
              width="32"
              height="32"
              viewBox="0 0 24 24"
              stroke="currentColor"
              fill="none"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 4H5a2 2 0 0 0-2 2v3m18 0V6a2 2 0 0 0-2-2h-3M3 15v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M7 17a5 4 0 0 1 10 0" />
              <circle cx="12" cy="9" r="3" />
            </svg>
            <strong>{t("studio.stage.emptyUploadTitle")}</strong>
            <span>{t("studio.stage.photoHint")}</span>
          </button>
        )}
      </div>

      <div className="studio-stage-corner-badges">
        {isLowResSubject && subjectDims && (
          <div className="studio-lowres-chip" role="status" title={t("studio.stage.lowResTooltip")}>
            {t("studio.stage.lowResChip", {
              width: subjectDims.width,
              height: subjectDims.height,
            })}
          </div>
        )}
        {showPhysicalGuides && outOfFrameHem && (
          <div className="studio-lowres-chip" title={t("studio.stage.outOfFrameTooltip")}>
            {t("studio.stage.outOfFrameChip")}
          </div>
        )}
      </div>
    </section>
  );
}
