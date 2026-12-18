import { trimAndKeyGarmentImage } from "../../../lib/garmentTrim";
import { clamp01, type ProportionResult } from "../../../lib/proportion";
import type {
  ContainRect,
  NormalizedOverlayBox,
  OverlayDragPayload,
  StudioOverlayLayer,
  StudioOverlayLayerInput,
} from "./overlayTypes";

export const OVERLAY_DRAG_MIME = "application/x-freestyle-garment";

const MAX_CUTOUT_CACHE = 64;
type Cutout = Required<Pick<StudioOverlayLayer, "cutoutSrc" | "cutoutAspect">>;
const resolvedCutoutCache = new Map<string, Cutout>();
const pendingCutoutCache = new Map<string, Promise<Cutout | undefined>>();

export async function resolveOverlayCutout(rawSrc: string): Promise<Cutout | undefined> {
  if (!rawSrc) return undefined;
  const hit = resolvedCutoutCache.get(rawSrc);
  if (hit) {
    return hit;
  }
  const pending = pendingCutoutCache.get(rawSrc);
  if (pending) {
    return await pending;
  }
  const task = trimAndKeyGarmentImage(rawSrc)
    .then(async (cutout) => {
      const cutoutSrc = cutout || rawSrc;
      const image = await loadImageElement(cutoutSrc, false);
      const cutoutAspect = image.naturalWidth / image.naturalHeight;
      if (!Number.isFinite(cutoutAspect) || cutoutAspect <= 0) return undefined;
      const ready = { cutoutSrc, cutoutAspect };
      if (resolvedCutoutCache.size >= MAX_CUTOUT_CACHE) {
        const oldestKey = resolvedCutoutCache.keys().next().value;
        if (oldestKey) {
          resolvedCutoutCache.delete(oldestKey);
        }
      }
      resolvedCutoutCache.set(rawSrc, ready);
      return ready;
    })
    .catch(() => undefined)
    .finally(() => {
      pendingCutoutCache.delete(rawSrc);
    });
  pendingCutoutCache.set(rawSrc, task);
  return await task;
}

export function clearOverlayCutoutCache(): void {
  resolvedCutoutCache.clear();
  pendingCutoutCache.clear();
}

export function clampOverlayScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(2.4, Math.max(0.3, value));
}

export function clampOverlayOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.94;
  return Math.min(1, Math.max(0.2, value));
}

export function clampOffsetNorm(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.6, Math.max(-0.6, value));
}

export function defaultZIndexForCategory(
  category: string,
  existingLayers: readonly StudioOverlayLayer[],
): number {
  const maxZ = existingLayers.reduce((max, layer) => Math.max(max, layer.zIndex), 0);
  if (category === "bottom" || category === "shoes") {
    return Math.max(1, maxZ === 0 ? 1 : maxZ);
  }
  if (category === "outerwear" || category === "bag" || category === "accessory") {
    return maxZ + 2;
  }
  return maxZ + 1;
}

export function sortOverlayLayers(
  layers: readonly StudioOverlayLayer[],
): readonly StudioOverlayLayer[] {
  return [...layers].sort((a, b) => a.zIndex - b.zIndex);
}

export function createOverlayLayer(
  input: StudioOverlayLayerInput,
  existingLayers: readonly StudioOverlayLayer[],
): StudioOverlayLayer {
  const cached = resolvedCutoutCache.get(input.rawSrc);
  return {
    id: input.id ?? crypto.randomUUID(),
    itemId: input.itemId,
    name: input.name,
    category: input.category,
    rawSrc: input.rawSrc,
    cutoutSrc: input.cutoutSrc ?? cached?.cutoutSrc ?? input.rawSrc,
    cutoutAspect: input.cutoutSrc ? undefined : cached?.cutoutAspect,
    offsetXNorm: 0,
    offsetYNorm: 0,
    scaleX: 1,
    scaleY: 1,
    opacity: 0.94,
    visible: true,
    zIndex: input.zIndex ?? defaultZIndexForCategory(input.category, existingLayers),
  };
}

export function encodeOverlayDragPayload(payload: OverlayDragPayload): string {
  return JSON.stringify(payload);
}

export function parseOverlayDragPayload(raw: string): OverlayDragPayload | undefined {
  if (!raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<OverlayDragPayload>;
    if (!parsed || typeof parsed.rawSrc !== "string" || !parsed.rawSrc) {
      return undefined;
    }
    return {
      itemId: typeof parsed.itemId === "string" ? parsed.itemId : undefined,
      name: typeof parsed.name === "string" && parsed.name ? parsed.name : "Garment",
      category: typeof parsed.category === "string" && parsed.category ? parsed.category : "top",
      rawSrc: parsed.rawSrc,
      brand: typeof parsed.brand === "string" ? parsed.brand : undefined,
      selectedSize: typeof parsed.selectedSize === "string" ? parsed.selectedSize : undefined,
      garmentLengthCm:
        typeof parsed.garmentLengthCm === "number" && Number.isFinite(parsed.garmentLengthCm)
          ? parsed.garmentLengthCm
          : undefined,
      garmentShoulderCm:
        typeof parsed.garmentShoulderCm === "number" && Number.isFinite(parsed.garmentShoulderCm)
          ? parsed.garmentShoulderCm
          : undefined,
      garmentChestCm:
        typeof parsed.garmentChestCm === "number" && Number.isFinite(parsed.garmentChestCm)
          ? parsed.garmentChestCm
          : undefined,
      sleeveLengthCm:
        typeof parsed.sleeveLengthCm === "number" && Number.isFinite(parsed.sleeveLengthCm)
          ? parsed.sleeveLengthCm
          : undefined,
    };
  } catch {
    return undefined;
  }
}

export function computeContainRect(
  containerWidth: number,
  containerHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): ContainRect {
  if (containerWidth <= 0 || containerHeight <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
    return {
      x: 0,
      y: 0,
      width: Math.max(0, containerWidth),
      height: Math.max(0, containerHeight),
    };
  }
  const scale = Math.min(containerWidth / naturalWidth, containerHeight / naturalHeight);
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return {
    x: (containerWidth - width) / 2,
    y: (containerHeight - height) / 2,
    width,
    height,
  };
}

function computePlacement(category: string, proportion?: ProportionResult): NormalizedOverlayBox {
  const anchor = proportion?.anchor;
  const centerX = anchor?.centerX ?? 0.5;
  const upperTop = anchor?.topY ?? 0.2;
  const upperBottom = anchor?.bottomY ?? 0.52;
  const upperLeft = anchor?.leftX ?? 0.34;
  const upperRight = anchor?.rightX ?? 0.66;
  const upperWidth = Math.max(0.12, upperRight - upperLeft);
  const upperHeight = Math.max(0.1, upperBottom - upperTop);

  if (category === "bottom") {
    const top = clamp01(proportion?.estimatedWaistY ?? Math.max(0.36, upperBottom - 0.03));
    const height = Math.min(0.48, Math.max(0.24, upperHeight * 1.28));
    const width = Math.min(0.65, upperWidth * 0.94);
    const left = clamp01(centerX - width / 2);
    return {
      left,
      top,
      width,
      height,
      centerX: left + width / 2,
      bottom: Math.min(0.96, top + height),
    };
  }

  if (category === "dress") {
    const top = clamp01(upperTop);
    const height = Math.min(0.72, Math.max(0.36, upperHeight * 1.52));
    const width = Math.min(0.72, upperWidth * 1.06);
    const left = clamp01(centerX - width / 2);
    return {
      left,
      top,
      width,
      height,
      centerX: left + width / 2,
      bottom: Math.min(0.96, top + height),
    };
  }

  if (category === "shoes") {
    const hipY = proportion?.estimatedHipY ?? upperBottom;
    const top = clamp01(Math.max(0.74, hipY + 0.24));
    const height = Math.min(0.18, Math.max(0.1, 0.94 - top));
    const width = Math.min(0.45, upperWidth * 0.72);
    const left = clamp01(centerX - width / 2);
    return {
      left,
      top,
      width,
      height,
      centerX: left + width / 2,
      bottom: Math.min(0.97, top + height),
    };
  }

  if (category === "bag" || category === "accessory") {
    const top = clamp01(proportion?.estimatedHipY ?? upperBottom - 0.02);
    const width = Math.min(0.3, Math.max(0.14, upperWidth * 0.56));
    const height = Math.min(0.28, Math.max(0.14, upperHeight * 0.6));
    const left = clamp01(Math.min(0.92 - width, upperRight - width * 0.25));
    return {
      left,
      top,
      width,
      height,
      centerX: left + width / 2,
      bottom: Math.min(0.95, top + height),
    };
  }

  return {
    left: centerX - upperWidth / 2,
    top: upperTop,
    width: upperWidth,
    height: upperBottom - upperTop,
    centerX,
    bottom: upperBottom,
  };
}

type SurfaceDimensions = Pick<ContainRect, "width" | "height">;

export function computeBaseLayerBox(
  layer: Pick<StudioOverlayLayer, "category" | "cutoutAspect">,
  surface: SurfaceDimensions,
  proportion?: ProportionResult,
): NormalizedOverlayBox {
  const placement = computePlacement(layer.category, proportion);
  // Width is normalized by the portrait width, while height is normalized by its height.
  const width =
    layer.cutoutAspect && surface.width > 0 && surface.height > 0
      ? (placement.height * surface.height * layer.cutoutAspect) / surface.width
      : placement.width;
  return { ...placement, width, left: placement.centerX - width / 2 };
}

export function computeEffectiveLayerBox(
  layer: StudioOverlayLayer,
  surface: SurfaceDimensions,
  proportion?: ProportionResult,
): NormalizedOverlayBox {
  const base = computeBaseLayerBox(layer, surface, proportion);
  const width = base.width * clampOverlayScale(layer.scaleX);
  const height = base.height * clampOverlayScale(layer.scaleY);
  const centerX = clamp01(base.centerX + clampOffsetNorm(layer.offsetXNorm));
  const top = base.top + clampOffsetNorm(layer.offsetYNorm);
  return {
    left: centerX - width / 2,
    top,
    width,
    height,
    centerX,
    bottom: top + height,
  };
}

export function resizeOverlayLayer(
  scaleX: number,
  scaleY: number,
  deltaX: number,
  deltaY: number,
  stretch: boolean,
) {
  const horizontal = Math.abs(deltaX / scaleX) > Math.abs(deltaY / scaleY);
  if (stretch) {
    return horizontal
      ? { scaleX: clampOverlayScale(scaleX + deltaX), scaleY }
      : { scaleX, scaleY: clampOverlayScale(scaleY + deltaY) };
  }
  const factor = 1 + (horizontal ? deltaX / scaleX : deltaY / scaleY);
  const common = Math.max(
    0.3 / Math.min(scaleX, scaleY),
    Math.min(2.4 / Math.max(scaleX, scaleY), factor),
  );
  return { scaleX: scaleX * common, scaleY: scaleY * common };
}

function loadImageElement(src: string, cors = true): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (cors) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`overlay_image_load_failed:${src}`));
    img.src = src;
  });
}

export async function exportVisualGuideBlob(
  subjectSrc: string,
  subjectDimensions: { readonly width: number; readonly height: number } | undefined,
  layers: readonly StudioOverlayLayer[],
  proportion?: ProportionResult,
): Promise<Blob> {
  const subjectImg = await loadImageElement(subjectSrc);
  const width = Math.max(1, Math.round(subjectDimensions?.width || subjectImg.naturalWidth || 900));
  const height = Math.max(
    1,
    Math.round(subjectDimensions?.height || subjectImg.naturalHeight || 1200),
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("canvas_unavailable");
  }

  ctx.drawImage(subjectImg, 0, 0, width, height);

  const visibleLayers = sortOverlayLayers(layers).filter((layer) => layer.visible);
  for (const layer of visibleLayers) {
    const ready = layer.cutoutAspect ? layer : await resolveOverlayCutout(layer.rawSrc);
    let garmentImg: HTMLImageElement | undefined;
    try {
      garmentImg = await loadImageElement(ready?.cutoutSrc || layer.cutoutSrc || layer.rawSrc);
    } catch {
      if (layer.cutoutSrc && layer.rawSrc && layer.cutoutSrc !== layer.rawSrc) {
        try {
          garmentImg = await loadImageElement(layer.rawSrc);
        } catch {
          garmentImg = undefined;
        }
      }
    }
    if (!garmentImg) {
      continue;
    }
    const box = computeEffectiveLayerBox(
      { ...layer, cutoutAspect: garmentImg.naturalWidth / garmentImg.naturalHeight },
      { width, height },
      proportion,
    );
    ctx.save();
    ctx.globalAlpha = clampOverlayOpacity(layer.opacity);
    ctx.drawImage(
      garmentImg,
      box.left * width,
      box.top * height,
      box.width * width,
      box.height * height,
    );
    ctx.restore();
  }

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("visual_guide_export_failed"))),
      "image/png",
    );
  });
}
