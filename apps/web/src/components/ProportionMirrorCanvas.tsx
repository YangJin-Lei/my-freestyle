import {
  type DragEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { assetUrl, messageOf } from "../api";
import { trimAndKeyGarmentImage } from "../lib/garmentTrim";
import { isLowResolutionDimensions } from "../lib/image";
import {
  DEFAULT_FULL_BODY_KEY,
  DEFAULT_PORTRAIT_KEY,
  getPhotoCalibration,
  getPhotoCameraMeta,
  getSetting,
  type PhotoCameraMeta,
  savePhoto,
  savePhotoCalibration,
  savePhotoCameraMeta,
} from "../lib/photoStore";
import {
  type BodyPhotoAnchors,
  calibrateGarmentProportion,
  clamp01,
  type GarmentMetricsInput,
  type ProportionResult,
} from "../lib/proportion";
import { usePhotoUrl } from "../lib/useObjectUrl";
import { CameraDistanceBar } from "./CameraDistanceBar";

export type FramingMode = "full_body" | "half_body";

export interface GarmentOverlayBox {
  readonly photoId?: string;
  readonly assetId?: string;
  readonly label: string;
  readonly centerX: number;
  readonly topY: number;
  readonly widthRatio: number;
  readonly heightRatio: number;
}

export interface MirrorBodyMetrics {
  readonly heightCm?: number;
  readonly shoulderWidthCm?: number;
  readonly chestCm?: number;
  readonly waistCm?: number;
}

export interface ProportionMirrorCanvasProps {
  readonly photoId?: string;
  readonly onPhotoChange?: (photoId: string | undefined) => void;
  readonly showProfileSelector?: boolean;
  readonly defaultCalibrationOpen?: boolean;
  readonly photoLabel?: string;
  readonly emptyText?: string;
  readonly bodyMetrics?: MirrorBodyMetrics;
  readonly garmentMetrics: GarmentMetricsInput;
  readonly lockProportion: boolean;
  readonly onLockProportionChange: (locked: boolean) => void;
  readonly garmentOverlay?: GarmentOverlayBox;
  readonly overlaySelected?: boolean;
  readonly onSelectOverlay?: () => void;
  readonly onGarmentOverlayChange?: (next: GarmentOverlayBox) => void;
  readonly onProportionState?: (state: {
    readonly proportion?: ProportionResult;
    readonly photoSize?: { readonly width: number; readonly height: number };
    readonly anchors: BodyPhotoAnchors;
    readonly framing: FramingMode;
    readonly effectiveHeightCm?: number;
  }) => void;
  readonly onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop?: (event: DragEvent<HTMLDivElement>) => void;
  readonly onStageClick?: () => void;
  readonly extraLayers?: ReactNode;
}

type DragTarget =
  | { readonly kind: "line"; readonly key: keyof BodyPhotoAnchors; readonly axis: "x" | "y" }
  | {
      readonly kind: "overlay-move";
      readonly startX: number;
      readonly startY: number;
      readonly originCenterX: number;
      readonly originTopY: number;
    }
  | {
      readonly kind: "overlay-resize";
      readonly startX: number;
      readonly startY: number;
      readonly originWidth: number;
      readonly originHeight: number;
    };

const DEFAULT_FULL_BODY_ANCHORS: BodyPhotoAnchors = {
  headTopY: 0.08,
  footBottomY: 0.92,
  shoulderLeftX: 0.34,
  shoulderRightX: 0.66,
};

const DEFAULT_HALF_BODY_ANCHORS: BodyPhotoAnchors = {
  shoulderY: 0.22,
  hipY: 0.72,
  shoulderLeftX: 0.3,
  shoulderRightX: 0.7,
};

const CONFIDENCE_LABEL: Record<ProportionResult["confidence"], string> = {
  high: "高置信度",
  medium: "中置信度",
  low: "低置信度",
};

function defaultAnchorsFor(framing: FramingMode): BodyPhotoAnchors {
  return framing === "full_body" ? DEFAULT_FULL_BODY_ANCHORS : DEFAULT_HALF_BODY_ANCHORS;
}

export function ProportionMirrorCanvas(props: ProportionMirrorCanvasProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const backgroundUrl = usePhotoUrl(props.photoId);
  const localOverlayUrl = usePhotoUrl(props.garmentOverlay?.photoId);
  const overlayUrl =
    localOverlayUrl ??
    (props.garmentOverlay?.assetId ? assetUrl(props.garmentOverlay.assetId) : undefined);

  const [calibrationOpen, setCalibrationOpen] = useState(Boolean(props.defaultCalibrationOpen));
  const [hideOverlay, setHideOverlay] = useState(false);
  const [autoTrimGarment, setAutoTrimGarment] = useState(true);
  const [trimmedOverlayUrl, setTrimmedOverlayUrl] = useState<string>();
  const [hasStoredCalibration, setHasStoredCalibration] = useState(false);
  const [profileFullBodyId, setProfileFullBodyId] = useState<string>();
  const [profilePortraitId, setProfilePortraitId] = useState<string>();
  const [profilePickerNotice, setProfilePickerNotice] = useState(false);
  const [framing, setFraming] = useState<FramingMode>("full_body");
  const [anchors, setAnchors] = useState<BodyPhotoAnchors>(DEFAULT_FULL_BODY_ANCHORS);
  const [cameraMeta, setCameraMeta] = useState<PhotoCameraMeta>({});
  const [photoSize, setPhotoSize] = useState<{ width: number; height: number }>();
  const [fallbackHeightCm, setFallbackHeightCm] = useState("170");
  const [dragTarget, setDragTarget] = useState<DragTarget | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const handlePhotoFile = async (file: File | undefined) => {
    if (!file || !props.onPhotoChange) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setPhotoError("请选择图片文件");
      return;
    }
    setUploadingPhoto(true);
    setPhotoError("");
    try {
      const id = await savePhoto(file, "upload");
      props.onPhotoChange(id);
    } catch (cause) {
      setPhotoError(messageOf(cause));
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  useEffect(() => {
    if (props.showProfileSelector === false) {
      return;
    }
    let cancelled = false;
    Promise.all([
      getSetting(DEFAULT_FULL_BODY_KEY).catch(() => undefined),
      getSetting(DEFAULT_PORTRAIT_KEY).catch(() => undefined),
    ]).then(([fullBody, portrait]) => {
      if (cancelled) {
        return;
      }
      setProfileFullBodyId(fullBody);
      setProfilePortraitId(portrait);
    });
    return () => {
      cancelled = true;
    };
  }, [props.showProfileSelector]);

  useEffect(() => {
    setPhotoSize(undefined);
    let cancelled = false;
    if (!props.photoId) {
      setFraming("full_body");
      setAnchors(DEFAULT_FULL_BODY_ANCHORS);
      setCameraMeta({});
      setHasStoredCalibration(false);
      return;
    }
    void Promise.all([getPhotoCalibration(props.photoId), getPhotoCameraMeta(props.photoId)]).then(
      ([storedCalibration, storedCamera]) => {
        if (cancelled) {
          return;
        }
        if (storedCalibration) {
          setFraming(storedCalibration.framing);
          setAnchors(storedCalibration.anchors);
          setHasStoredCalibration(true);
        } else {
          setFraming("full_body");
          setAnchors(DEFAULT_FULL_BODY_ANCHORS);
          setHasStoredCalibration(false);
        }
        setCameraMeta(storedCamera ?? storedCalibration?.camera ?? {});
      },
    );
    return () => {
      cancelled = true;
    };
  }, [props.photoId]);

  const effectiveHeightCm = useMemo(() => {
    if (props.bodyMetrics?.heightCm && props.bodyMetrics.heightCm > 0) {
      return props.bodyMetrics.heightCm;
    }
    const parsed = Number(fallbackHeightCm);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }, [props.bodyMetrics?.heightCm, fallbackHeightCm]);

  const activeAnchors = useMemo<BodyPhotoAnchors>(() => {
    if (framing === "full_body") {
      return {
        headTopY: anchors.headTopY ?? DEFAULT_FULL_BODY_ANCHORS.headTopY,
        footBottomY: anchors.footBottomY ?? DEFAULT_FULL_BODY_ANCHORS.footBottomY,
        shoulderLeftX: anchors.shoulderLeftX ?? DEFAULT_FULL_BODY_ANCHORS.shoulderLeftX,
        shoulderRightX: anchors.shoulderRightX ?? DEFAULT_FULL_BODY_ANCHORS.shoulderRightX,
      };
    }
    return {
      shoulderY: anchors.shoulderY ?? DEFAULT_HALF_BODY_ANCHORS.shoulderY,
      hipY: anchors.hipY ?? DEFAULT_HALF_BODY_ANCHORS.hipY,
      shoulderLeftX: anchors.shoulderLeftX ?? DEFAULT_HALF_BODY_ANCHORS.shoulderLeftX,
      shoulderRightX: anchors.shoulderRightX ?? DEFAULT_HALF_BODY_ANCHORS.shoulderRightX,
    };
  }, [framing, anchors]);

  const calibrationEvaluation = useMemo<{
    readonly result?: ProportionResult;
    readonly error?: string;
  }>(() => {
    if (!photoSize || !effectiveHeightCm) {
      return {};
    }
    try {
      const isHalfBody = framing === "half_body";
      const result = calibrateGarmentProportion({
        photo: { imageWidth: photoSize.width, imageHeight: photoSize.height },
        anchors: activeAnchors,
        photoMode: isHalfBody ? "half_body" : "full_body",
        anchorSources: hasStoredCalibration
          ? undefined
          : {
              headTopY: isHalfBody ? undefined : "default",
              footBottomY: isHalfBody ? undefined : "default",
              shoulderY: isHalfBody ? "default" : undefined,
              hipY: isHalfBody ? "default" : undefined,
              shoulderLeftX: "default",
              shoulderRightX: "default",
            },
        body: {
          heightCm: effectiveHeightCm,
          shoulderCm: props.bodyMetrics?.shoulderWidthCm,
          chestCm: props.bodyMetrics?.chestCm,
          waistCm: props.bodyMetrics?.waistCm,
        },
        garment: props.garmentMetrics,
        camera: {
          focalLength35mm: cameraMeta?.exif?.focalLength35mm,
          distancePreset: cameraMeta?.distancePreset,
          distanceCm: cameraMeta?.manualDistanceCm,
          distanceSemantics: cameraMeta?.isMirrorSelfie ? "subject_to_mirror" : "optical_path",
          isMirrorSelfie: cameraMeta?.isMirrorSelfie,
        },
      });
      return { result };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [
    photoSize,
    effectiveHeightCm,
    activeAnchors,
    hasStoredCalibration,
    framing,
    props.bodyMetrics,
    props.garmentMetrics,
    cameraMeta,
  ]);

  const proportion = calibrationEvaluation.result;

  useEffect(() => {
    if (!overlayUrl) {
      setTrimmedOverlayUrl(undefined);
      setHideOverlay(false);
      return;
    }
    if (!autoTrimGarment) {
      setTrimmedOverlayUrl(overlayUrl);
      return;
    }
    let cancelled = false;
    let createdObjectUrl: string | undefined;
    setTrimmedOverlayUrl(overlayUrl);
    void trimAndKeyGarmentImage(overlayUrl).then((resolved) => {
      if (cancelled) {
        if (resolved && resolved !== overlayUrl && resolved.startsWith("blob:")) {
          URL.revokeObjectURL(resolved);
        }
        return;
      }
      if (resolved && resolved !== overlayUrl && resolved.startsWith("blob:")) {
        createdObjectUrl = resolved;
      }
      setTrimmedOverlayUrl(resolved ?? overlayUrl);
    });
    return () => {
      cancelled = true;
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [overlayUrl, autoTrimGarment]);

  const { onProportionState } = props;
  useEffect(() => {
    onProportionState?.({
      proportion,
      photoSize,
      anchors: activeAnchors,
      framing,
      effectiveHeightCm,
    });
  }, [onProportionState, proportion, photoSize, activeAnchors, framing, effectiveHeightCm]);

  const persistCalibration = (nextFraming: FramingMode, nextAnchors: BodyPhotoAnchors) => {
    if (!props.photoId) {
      return;
    }
    setHasStoredCalibration(true);
    void savePhotoCalibration(props.photoId, {
      framing: nextFraming,
      anchors: nextAnchors,
      camera: Object.keys(cameraMeta).length > 0 ? cameraMeta : undefined,
      updatedAt: new Date().toISOString(),
    });
  };

  const switchFraming = (next: FramingMode) => {
    setFraming(next);
    const nextAnchors = defaultAnchorsFor(next);
    setAnchors(nextAnchors);
    persistCalibration(next, nextAnchors);
  };

  const resetAnchors = () => {
    const nextAnchors = defaultAnchorsFor(framing);
    setAnchors(nextAnchors);
    persistCalibration(framing, nextAnchors);
  };

  const snapOverlayToAnchor = () => {
    if (!proportion || !props.garmentOverlay || !props.onGarmentOverlayChange) {
      return;
    }
    props.onGarmentOverlayChange({
      ...props.garmentOverlay,
      centerX: proportion.anchor.centerX,
      topY: proportion.anchor.topY,
      widthRatio: proportion.overlayWidthRatio,
      heightRatio: proportion.overlayHeightRatio,
    });
  };

  const updateLinePosition = (
    key: keyof BodyPhotoAnchors,
    axis: "x" | "y",
    clientX: number,
    clientY: number,
  ) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const raw =
      axis === "y"
        ? clamp01((clientY - rect.top) / rect.height)
        : clamp01((clientX - rect.left) / rect.width);

    setAnchors((previous) => {
      const base = { ...activeAnchors, ...previous };
      const next: Record<string, number | undefined> = { ...base };
      if (key === "headTopY") {
        next.headTopY = Math.min(raw, (base.footBottomY ?? 0.92) - 0.1);
      } else if (key === "footBottomY") {
        next.footBottomY = Math.max(raw, (base.headTopY ?? 0.08) + 0.1);
      } else if (key === "shoulderY") {
        next.shoulderY = Math.min(raw, (base.hipY ?? 0.72) - 0.08);
      } else if (key === "hipY") {
        next.hipY = Math.max(raw, (base.shoulderY ?? 0.22) + 0.08);
      } else if (key === "shoulderLeftX") {
        next.shoulderLeftX = Math.min(raw, (base.shoulderRightX ?? 0.66) - 0.08);
      } else if (key === "shoulderRightX") {
        next.shoulderRightX = Math.max(raw, (base.shoulderLeftX ?? 0.34) + 0.08);
      }
      persistCalibration(framing, next as BodyPhotoAnchors);
      return next as BodyPhotoAnchors;
    });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragTarget) {
      return;
    }
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return;
    }

    if (dragTarget.kind === "line") {
      updateLinePosition(dragTarget.key, dragTarget.axis, event.clientX, event.clientY);
      return;
    }

    if (!props.garmentOverlay || !props.onGarmentOverlayChange) {
      return;
    }

    const dx = (event.clientX - dragTarget.startX) / rect.width;
    const dy = (event.clientY - dragTarget.startY) / rect.height;

    if (dragTarget.kind === "overlay-move") {
      const widthRatio =
        props.lockProportion && proportion
          ? proportion.overlayWidthRatio
          : props.garmentOverlay.widthRatio;
      const heightRatio =
        props.lockProportion && proportion
          ? proportion.overlayHeightRatio
          : props.garmentOverlay.heightRatio;
      props.onGarmentOverlayChange({
        ...props.garmentOverlay,
        centerX: clamp01(dragTarget.originCenterX + dx),
        topY: clamp01(dragTarget.originTopY + dy),
        widthRatio,
        heightRatio,
      });
      return;
    }

    if (!props.lockProportion) {
      props.onGarmentOverlayChange({
        ...props.garmentOverlay,
        widthRatio: Math.min(0.95, Math.max(0.08, dragTarget.originWidth + dx * 2)),
        heightRatio: Math.min(0.95, Math.max(0.08, dragTarget.originHeight + dy)),
      });
    }
  };

  const handlePointerUp = () => {
    setDragTarget(null);
  };

  const renderedOverlay = useMemo(() => {
    if (!props.garmentOverlay) {
      return undefined;
    }
    if (props.lockProportion && proportion) {
      return {
        ...props.garmentOverlay,
        centerX: proportion.anchor.centerX,
        topY: proportion.anchor.topY,
        widthRatio: proportion.overlayWidthRatio,
        heightRatio: proportion.overlayHeightRatio,
      };
    }
    return props.garmentOverlay;
  }, [props.garmentOverlay, props.lockProportion, proportion]);

  const guideLines =
    framing === "full_body"
      ? [
          {
            key: "headTopY" as const,
            axis: "y" as const,
            label: "头顶",
            value: activeAnchors.headTopY ?? 0.08,
          },
          {
            key: "footBottomY" as const,
            axis: "y" as const,
            label: "脚底",
            value: activeAnchors.footBottomY ?? 0.92,
          },
          {
            key: "shoulderLeftX" as const,
            axis: "x" as const,
            label: "左肩",
            value: activeAnchors.shoulderLeftX ?? 0.34,
          },
          {
            key: "shoulderRightX" as const,
            axis: "x" as const,
            label: "右肩",
            value: activeAnchors.shoulderRightX ?? 0.66,
          },
        ]
      : [
          {
            key: "shoulderY" as const,
            axis: "y" as const,
            label: "肩线",
            value: activeAnchors.shoulderY ?? 0.22,
          },
          {
            key: "hipY" as const,
            axis: "y" as const,
            label: "胯线",
            value: activeAnchors.hipY ?? 0.72,
          },
          {
            key: "shoulderLeftX" as const,
            axis: "x" as const,
            label: "左肩",
            value: activeAnchors.shoulderLeftX ?? 0.3,
          },
          {
            key: "shoulderRightX" as const,
            axis: "x" as const,
            label: "右肩",
            value: activeAnchors.shoulderRightX ?? 0.7,
          },
        ];

  const isLowResolutionPhoto =
    photoSize !== undefined && isLowResolutionDimensions(photoSize.width, photoSize.height);

  return (
    <div className="mirror-block">
      <div className="mirror-toolbar">
        {props.onPhotoChange && (
          <div className="mirror-seg">
            {props.showProfileSelector !== false &&
              (profileFullBodyId || profilePortraitId ? (
                <select
                  className="mirror-profile-select"
                  aria-label="从个人中心选用"
                  value={
                    props.photoId && props.photoId === profileFullBodyId
                      ? profileFullBodyId
                      : props.photoId && props.photoId === profilePortraitId
                        ? profilePortraitId
                        : ""
                  }
                  onChange={(event) => {
                    const selected = event.target.value;
                    if (selected) {
                      setProfilePickerNotice(false);
                      props.onPhotoChange?.(selected);
                    }
                  }}
                >
                  <option value="">从个人中心选用</option>
                  {profileFullBodyId && (
                    <option value={profileFullBodyId}>个人中心 · 全身照（推荐）</option>
                  )}
                  {profilePortraitId && (
                    <option value={profilePortraitId}>个人中心 · 本人照</option>
                  )}
                </select>
              ) : (
                <button
                  type="button"
                  className="button compact-btn"
                  onClick={() => setProfilePickerNotice((previous) => !previous)}
                >
                  从个人中心选用
                </button>
              ))}
            <button
              type="button"
              className="button secondary compact-btn"
              disabled={uploadingPhoto}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadingPhoto ? "读取中…" : "本地上传临时照"}
            </button>
            {props.photoId && (
              <button
                type="button"
                className="link-button"
                onClick={() => props.onPhotoChange?.(undefined)}
              >
                移除
              </button>
            )}
          </div>
        )}

        <label className="mirror-toggle">
          <input
            type="checkbox"
            checked={calibrationOpen}
            onChange={(event) => setCalibrationOpen(event.target.checked)}
            disabled={!props.photoId}
          />
          <span>身体比例标定</span>
        </label>

        {calibrationOpen && (
          <div className="mirror-seg">
            <button
              type="button"
              className={framing === "full_body" ? "mirror-seg-btn active" : "mirror-seg-btn"}
              onClick={() => switchFraming("full_body")}
            >
              全身照
            </button>
            <button
              type="button"
              className={framing === "half_body" ? "mirror-seg-btn active" : "mirror-seg-btn"}
              onClick={() => switchFraming("half_body")}
            >
              半身照
            </button>
            <button type="button" className="link-button" onClick={resetAnchors}>
              重置标定
            </button>
          </div>
        )}

        <label className="mirror-toggle">
          <input
            type="checkbox"
            checked={props.lockProportion}
            onChange={(event) => props.onLockProportionChange(event.target.checked)}
          />
          <span>锁定真实比例</span>
        </label>

        {overlayUrl && (
          <>
            <label className="mirror-toggle">
              <input
                type="checkbox"
                checked={hideOverlay}
                onChange={(event) => setHideOverlay(event.target.checked)}
              />
              <span>隐藏叠加图</span>
            </label>
            <label className="mirror-toggle">
              <input
                type="checkbox"
                checked={autoTrimGarment}
                onChange={(event) => setAutoTrimGarment(event.target.checked)}
              />
              <span>自动去白边</span>
            </label>
          </>
        )}

        {proportion &&
          overlayUrl &&
          !hideOverlay &&
          props.garmentOverlay &&
          props.onGarmentOverlayChange && (
            <button type="button" className="link-button" onClick={snapOverlayToAnchor}>
              对齐肩线锚点
            </button>
          )}
      </div>

      {profilePickerNotice && props.showProfileSelector !== false && (
        <div className="mirror-calibration-hint">
          <span>尚未在个人中心保存常用照片，先去设置可全站免重复上传：</span>
          <a className="text-link" href="#/profile">
            前往个人中心上传基准照
          </a>
        </div>
      )}

      <CameraDistanceBar
        hasPhoto={Boolean(props.photoId && backgroundUrl)}
        value={cameraMeta}
        onChange={(next) => {
          setCameraMeta(next);
          if (props.photoId) {
            void savePhotoCameraMeta(props.photoId, next);
          }
        }}
        derivedDistanceM={
          proportion?.cameraPerspective?.estimatedDistanceCm
            ? proportion.cameraPerspective.estimatedDistanceCm / 100
            : undefined
        }
        pitchLabel={
          proportion?.cameraPerspective?.pitchAngle === "top_down"
            ? "轻微俯拍"
            : proportion?.cameraPerspective?.pitchAngle === "low_angle"
              ? "轻微仰拍"
              : undefined
        }
      />

      {!props.bodyMetrics?.heightCm && (
        <div className="mirror-height-fallback">
          <span>
            未检测到个人中心身高，临时参考身高（cm）：
            <input
              className="mirror-height-input"
              type="number"
              min="100"
              max="230"
              step="1"
              value={fallbackHeightCm}
              onChange={(event) => setFallbackHeightCm(event.target.value)}
            />
          </span>
          <a className="text-link" href="#/profile">
            去个人中心完善身体数据
          </a>
        </div>
      )}

      <div
        ref={stageRef}
        className={
          !props.photoId && props.onPhotoChange ? "mirror-stage clickable" : "mirror-stage"
        }
        role="application"
        aria-label="镜面比例标定与拖拽画布"
        style={{ aspectRatio: photoSize ? `${photoSize.width} / ${photoSize.height}` : "3 / 4" }}
        onPointerDown={(event) => {
          if (
            event.target === stageRef.current ||
            (event.target as HTMLElement).classList.contains("mirror-background")
          ) {
            props.onStageClick?.();
          }
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDragOver={props.onDragOver}
        onDrop={props.onDrop}
      >
        {backgroundUrl ? (
          <img
            className="mirror-background"
            src={backgroundUrl}
            alt="本人镜面参考图"
            draggable={false}
            onLoad={(event) => {
              const target = event.currentTarget;
              if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                setPhotoSize({ width: target.naturalWidth, height: target.naturalHeight });
              }
            }}
          />
        ) : props.onPhotoChange && !props.photoId ? (
          <button
            type="button"
            className="canvas-empty-box canvas-empty-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            <span className="canvas-empty">{props.emptyText ?? "点击选择本人照片"}</span>
            <span className="canvas-empty-sub">支持直接点击上传正面全身或半身照片</span>
          </button>
        ) : (
          <div className="canvas-empty-box">
            <span className="canvas-empty">
              {props.photoId ? "加载中…" : (props.emptyText ?? "请先选择本人照片")}
            </span>
          </div>
        )}

        {props.extraLayers}

        {renderedOverlay && backgroundUrl && overlayUrl && !hideOverlay && (
          <button
            type="button"
            className={[
              "mirror-garment-overlay",
              props.lockProportion ? "locked" : "",
              props.overlaySelected ? "selected" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            style={{
              left: `${(renderedOverlay.centerX - renderedOverlay.widthRatio / 2) * 100}%`,
              top: `${renderedOverlay.topY * 100}%`,
              width: `${renderedOverlay.widthRatio * 100}%`,
              height: `${renderedOverlay.heightRatio * 100}%`,
            }}
            onClick={(event) => {
              event.stopPropagation();
              props.onSelectOverlay?.();
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onSelectOverlay?.();
              stageRef.current?.setPointerCapture(event.pointerId);
              setDragTarget({
                kind: "overlay-move",
                startX: event.clientX,
                startY: event.clientY,
                originCenterX: renderedOverlay.centerX,
                originTopY: renderedOverlay.topY,
              });
            }}
          >
            <img
              src={trimmedOverlayUrl ?? overlayUrl}
              alt={renderedOverlay.label}
              draggable={false}
            />
            {!props.lockProportion && (
              <span
                className="mirror-resize-handle"
                title="拖动缩放尺寸"
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  stageRef.current?.setPointerCapture(event.pointerId);
                  setDragTarget({
                    kind: "overlay-resize",
                    startX: event.clientX,
                    startY: event.clientY,
                    originWidth: renderedOverlay.widthRatio,
                    originHeight: renderedOverlay.heightRatio,
                  });
                }}
              />
            )}
          </button>
        )}

        {backgroundUrl && proportion && (calibrationOpen || Boolean(overlayUrl)) && (
          <div
            className="hem-guide-line"
            style={{ top: `${clamp01(proportion.anchor.bottomY) * 100}%` }}
            title={proportion.hemPlacementDescription}
          >
            <span className="hem-guide-tag">目标衣摆</span>
          </div>
        )}

        {calibrationOpen &&
          backgroundUrl &&
          guideLines.map((guide) => (
            <div
              key={guide.key}
              className={
                guide.axis === "y" ? "calibration-line horizontal" : "calibration-line vertical"
              }
              style={
                guide.axis === "y"
                  ? { top: `${guide.value * 100}%` }
                  : { left: `${guide.value * 100}%` }
              }
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                stageRef.current?.setPointerCapture(event.pointerId);
                setDragTarget({ kind: "line", key: guide.key, axis: guide.axis });
              }}
            >
              <span className="calibration-tag">{guide.label}</span>
            </div>
          ))}
      </div>

      {backgroundUrl && isLowResolutionPhoto && (
        <div className="mirror-calibration-hint" role="status">
          <span>
            当前原图分辨率偏低，易导致五官细节与衣物商标重绘漂移，建议换用高清原图（
            {photoSize.width}×{photoSize.height}）
          </span>
        </div>
      )}

      {backgroundUrl && overlayUrl && !hideOverlay && !props.lockProportion && (
        <div className="mirror-calibration-hint">
          <span>
            已解除比例锁定：当前拖拽与缩放仅用于本地预览示意，真实生图仍按物理尺寸与标定锚点计算
          </span>
        </div>
      )}

      {backgroundUrl && overlayUrl && !hideOverlay && !hasStoredCalibration && !calibrationOpen && (
        <div className="mirror-calibration-hint">
          <span>可开启「身体比例标定」对齐头脚提高精度</span>
          <button type="button" className="link-button" onClick={() => setCalibrationOpen(true)}>
            立即标定
          </button>
        </div>
      )}

      {proportion && (
        <div className="mirror-readout">
          <div className="mirror-readout-main">
            <span className={`badge confidence-${proportion.confidence}`}>
              {CONFIDENCE_LABEL[proportion.confidence]}
            </span>
            <span className="mirror-hem">{proportion.hemPlacementDescription}</span>
            <span className="mirror-scale">
              比例尺 {proportion.pxPerCmY.toFixed(2)} px/cm（{photoSize?.width}×{photoSize?.height}
              ）
            </span>
          </div>
          {proportion.warnings.length > 0 && (
            <ul className="mirror-warnings">
              {proportion.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {calibrationEvaluation.error && (
        <p className="error">标定参数异常：{calibrationEvaluation.error}</p>
      )}
      {photoError && <p className="error">{photoError}</p>}
      {props.onPhotoChange && (
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => void handlePhotoFile(event.target.files?.[0])}
        />
      )}
    </div>
  );
}
