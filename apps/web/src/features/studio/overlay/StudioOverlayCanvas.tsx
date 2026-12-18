import "./studio-overlay.css";
import {
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useI18n } from "../../../lib/i18n";
import type { ProportionResult } from "../../../lib/proportion";
import {
  clampOffsetNorm,
  clampOverlayOpacity,
  clampOverlayScale,
  computeContainRect,
  computeEffectiveLayerBox,
  OVERLAY_DRAG_MIME,
  parseOverlayDragPayload,
  resizeOverlayLayer,
  sortOverlayLayers,
} from "./overlayCompositor";
import type { ContainRect, OverlayDragPayload, StudioOverlayLayer } from "./overlayTypes";

type HandleCorner = "nw" | "ne" | "sw" | "se";

interface DragInteraction {
  readonly mode: "move" | "resize";
  readonly corner?: HandleCorner;
  readonly layerId: string;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly origOffsetX: number;
  readonly origOffsetY: number;
  readonly origScaleX: number;
  readonly origScaleY: number;
  readonly baseWidthPx: number;
  readonly baseHeightPx: number;
}

export interface StudioOverlayCanvasProps {
  readonly theme?: "vell" | "maison";
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  readonly enabled: boolean;
  readonly dropEnabled: boolean;
  readonly pointerLocked?: boolean;
  readonly layers: readonly StudioOverlayLayer[];
  readonly selectedLayerId?: string;
  readonly proportion?: ProportionResult;
  readonly subjectDimensions?: { readonly width: number; readonly height: number };
  readonly onSelectLayer: (id: string | undefined) => void;
  readonly onUpdateLayer: (
    id: string,
    patch: Partial<
      Pick<StudioOverlayLayer, "offsetXNorm" | "offsetYNorm" | "scaleX" | "scaleY" | "opacity">
    >,
  ) => void;
  readonly onResetLayer: (id: string) => void;
  readonly onBringForward: (id: string) => void;
  readonly onSendBackward: (id: string) => void;
  readonly onRemoveLayer: (id: string) => void;
  readonly onDropPayload: (payload: OverlayDragPayload) => void;
  readonly onDropFile: (file: File) => void;
}

export function StudioOverlayCanvas(props: StudioOverlayCanvasProps) {
  const { t } = useI18n();
  const [surfaceRect, setSurfaceRect] = useState<ContainRect>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [dragState, setDragState] = useState<DragInteraction | null>(null);

  useEffect(() => {
    const syncRect = () => {
      const container = props.containerRef.current;
      const img = props.imgRef.current;
      if (!container) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      const nw = img?.naturalWidth || props.subjectDimensions?.width || cw;
      const nh = img?.naturalHeight || props.subjectDimensions?.height || ch;
      setSurfaceRect(computeContainRect(cw, ch, nw, nh));
    };

    syncRect();
    const img = props.imgRef.current;
    img?.addEventListener("load", syncRect);
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", syncRect);
      return () => {
        img?.removeEventListener("load", syncRect);
        window.removeEventListener("resize", syncRect);
      };
    }
    const observer = new ResizeObserver(syncRect);
    if (props.containerRef.current) observer.observe(props.containerRef.current);
    if (props.imgRef.current) observer.observe(props.imgRef.current);
    return () => {
      img?.removeEventListener("load", syncRect);
      observer.disconnect();
    };
  }, [props.containerRef, props.imgRef, props.subjectDimensions]);

  const orderedLayers = useMemo(
    () => sortOverlayLayers(props.layers).filter((layer) => layer.visible && layer.cutoutAspect),
    [props.layers],
  );

  const selectedLayer = useMemo(
    () => orderedLayers.find((layer) => layer.id === props.selectedLayerId),
    [orderedLayers, props.selectedLayerId],
  );

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!props.dropEnabled) return;
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (types.includes(OVERLAY_DRAG_MIME) || types.includes("Files")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      if (!isDraggingOver) {
        setIsDraggingOver(true);
      }
    }
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const current = event.currentTarget;
    const related = event.relatedTarget as Node | null;
    if (related && current.contains(related)) return;
    setIsDraggingOver(false);
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    setIsDraggingOver(false);
    if (!props.dropEnabled) return;
    event.preventDefault();
    event.stopPropagation();

    const rawPayload = event.dataTransfer?.getData(OVERLAY_DRAG_MIME);
    if (rawPayload) {
      const parsed = parseOverlayDragPayload(rawPayload);
      if (parsed) {
        props.onDropPayload(parsed);
        return;
      }
    }
    const file = Array.from(event.dataTransfer?.files ?? []).find((f) =>
      f.type.startsWith("image/"),
    );
    if (file) {
      props.onDropFile(file);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragState || surfaceRect.width <= 0 || surfaceRect.height <= 0) return;
    const dx = event.clientX - dragState.startClientX;
    const dy = event.clientY - dragState.startClientY;

    if (dragState.mode === "move") {
      props.onUpdateLayer(dragState.layerId, {
        offsetXNorm: Number(
          clampOffsetNorm(dragState.origOffsetX + dx / surfaceRect.width).toFixed(4),
        ),
        offsetYNorm: Number(
          clampOffsetNorm(dragState.origOffsetY + dy / surfaceRect.height).toFixed(4),
        ),
      });
      return;
    }

    const signX = dragState.corner === "nw" || dragState.corner === "sw" ? -1 : 1;
    const signY = dragState.corner === "nw" || dragState.corner === "ne" ? -1 : 1;
    const widthDelta = (dx * signX * 2) / Math.max(24, dragState.baseWidthPx);
    const heightDelta = (dy * signY) / Math.max(24, dragState.baseHeightPx);
    const scale = resizeOverlayLayer(
      dragState.origScaleX,
      dragState.origScaleY,
      widthDelta,
      heightDelta,
      event.shiftKey,
    );
    props.onUpdateLayer(dragState.layerId, {
      ...scale,
      offsetYNorm:
        signY === -1
          ? dragState.origOffsetY +
            ((dragState.origScaleY - scale.scaleY) * dragState.baseHeightPx) / surfaceRect.height
          : dragState.origOffsetY,
    });
  };

  const stopDrag = () => {
    if (dragState) {
      setDragState(null);
    }
  };

  if (!props.enabled && !props.dropEnabled) {
    return null;
  }

  return (
    <div
      role="application"
      aria-label={t("studio.stage.ariaLabel")}
      className={[
        "studio-overlay-dropzone",
        props.theme === "maison" ? "theme-maison" : "theme-vell",
        props.dropEnabled ? "drop-accept" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          props.onSelectLayer(undefined);
        }
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
    >
      <div
        className={
          isDraggingOver ? "studio-overlay-surface is-dragging-over" : "studio-overlay-surface"
        }
        style={{
          left: `${surfaceRect.x}px`,
          top: `${surfaceRect.y}px`,
          width: `${surfaceRect.width}px`,
          height: `${surfaceRect.height}px`,
        }}
      >
        {isDraggingOver && (
          <div className="studio-overlay-drop-pill">{t("studio.overlay.dropActive")}</div>
        )}

        {props.enabled &&
          orderedLayers.map((layer) => {
            const box = computeEffectiveLayerBox(layer, surfaceRect, props.proportion);
            const scaleX = clampOverlayScale(layer.scaleX);
            const scaleY = clampOverlayScale(layer.scaleY);
            const isSelected = layer.id === props.selectedLayerId;
            const isDragging = dragState?.layerId === layer.id;
            const baseWidthPx = (box.width / scaleX) * surfaceRect.width;
            const baseHeightPx = (box.height / scaleY) * surfaceRect.height;

            return (
              <div
                key={layer.id}
                className={[
                  "studio-overlay-layer",
                  isSelected ? "selected" : "",
                  isDragging ? "dragging" : "",
                  props.pointerLocked ? "locked" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={{
                  left: `${box.left * 100}%`,
                  top: `${box.top * 100}%`,
                  width: `${box.width * 100}%`,
                  height: `${box.height * 100}%`,
                  zIndex: layer.zIndex,
                }}
                onPointerDown={(event) => {
                  if (props.pointerLocked) return;
                  event.stopPropagation();
                  event.preventDefault();
                  props.onSelectLayer(layer.id);
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setDragState({
                    mode: "move",
                    layerId: layer.id,
                    startClientX: event.clientX,
                    startClientY: event.clientY,
                    origOffsetX: layer.offsetXNorm,
                    origOffsetY: layer.offsetYNorm,
                    origScaleX: layer.scaleX,
                    origScaleY: layer.scaleY,
                    baseWidthPx,
                    baseHeightPx,
                  });
                }}
              >
                <div
                  className="studio-overlay-artwork"
                  style={{
                    width: `${100 / scaleX}%`,
                    height: `${100 / scaleY}%`,
                    transform: `scale(${scaleX}, ${scaleY})`,
                    opacity: clampOverlayOpacity(layer.opacity),
                  }}
                >
                  <img
                    className="studio-overlay-img"
                    src={layer.cutoutSrc}
                    alt={layer.name}
                    draggable={false}
                  />
                </div>

                {isSelected &&
                  !props.pointerLocked &&
                  (["nw", "ne", "sw", "se"] as const).map((corner) => (
                    <button
                      key={corner}
                      type="button"
                      className={`studio-overlay-handle ${corner}`}
                      tabIndex={-1}
                      aria-label={corner}
                      title={t("studio.overlay.resizeHint")}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        event.preventDefault();
                        event.currentTarget.setPointerCapture(event.pointerId);
                        setDragState({
                          mode: "resize",
                          corner,
                          layerId: layer.id,
                          startClientX: event.clientX,
                          startClientY: event.clientY,
                          origOffsetX: layer.offsetXNorm,
                          origOffsetY: layer.offsetYNorm,
                          origScaleX: layer.scaleX,
                          origScaleY: layer.scaleY,
                          baseWidthPx,
                          baseHeightPx,
                        });
                      }}
                    />
                  ))}
              </div>
            );
          })}
      </div>
      {props.enabled && selectedLayer && !props.pointerLocked && (
        <div className="studio-overlay-toolbar" onPointerDown={(event) => event.stopPropagation()}>
          <span className="studio-overlay-tb-name" title={selectedLayer.name}>
            {selectedLayer.name}
          </span>
          <input
            type="range"
            className="studio-overlay-tb-range"
            min={0.25}
            max={1}
            step={0.02}
            value={selectedLayer.opacity}
            aria-label={t("studio.overlay.opacityLabel")}
            onChange={(event) =>
              props.onUpdateLayer(selectedLayer.id, {
                opacity: Number(event.target.value),
              })
            }
          />
          {orderedLayers.length > 1 && (
            <>
              <button
                type="button"
                className="studio-overlay-tb-btn"
                title={t("studio.overlay.bringForward")}
                aria-label={t("studio.overlay.bringForward")}
                onClick={() => props.onBringForward(selectedLayer.id)}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m18 15-6-6-6 6" />
                </svg>
              </button>
              <button
                type="button"
                className="studio-overlay-tb-btn"
                title={t("studio.overlay.sendBackward")}
                aria-label={t("studio.overlay.sendBackward")}
                onClick={() => props.onSendBackward(selectedLayer.id)}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </>
          )}
          <button
            type="button"
            className="studio-overlay-tb-btn"
            onClick={() => props.onResetLayer(selectedLayer.id)}
          >
            {t("studio.overlay.resetAlign")}
          </button>
          <button
            type="button"
            className="studio-overlay-tb-btn"
            onClick={() => props.onRemoveLayer(selectedLayer.id)}
          >
            {t("studio.overlay.clearLayer")}
          </button>
        </div>
      )}
    </div>
  );
}
