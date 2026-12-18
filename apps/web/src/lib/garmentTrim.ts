export interface GarmentTrimCropBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
}

export interface GarmentRgbaProcessResult {
  readonly shouldTrimAndKey: boolean;
  readonly crop?: GarmentTrimCropBox;
  readonly backgroundMask?: Uint8Array;
}

const WHITE_LUMA_SOLID = 240;
const WHITE_LUMA_SOFT = 224;
const LOW_CHROMA_SPREAD = 22;
const SOFT_CHROMA_SPREAD = 28;
const MIN_BORDER_BACKDROP_RATIO = 0.6;
const MIN_FOREGROUND_RATIO = 0.12;
const MIN_CROP_SPAN_RATIO = 0.18;
const MAX_CENTER_BACKDROP_RATIO = 0.65;
const MIN_CENTER_BORDER_CONTRAST = 22;
const MIN_CROP_FILL_RATIO = 0.25;
const MIN_CROP_CENTER_OPACITY_RATIO = 0.35;
const MAX_SCAN_EDGE = 1200;

function pixelMetrics(data: Uint8ClampedArray, byteOffset: number) {
  const r = data[byteOffset] ?? 0;
  const g = data[byteOffset + 1] ?? 0;
  const b = data[byteOffset + 2] ?? 0;
  const a = data[byteOffset + 3] ?? 0;
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  return { r, g, b, a, luma, spread };
}

function greyBackdropRange(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  allowShadedFloor: boolean,
) {
  const size = Math.max(1, Math.min(12, Math.floor(Math.min(width, height) / 25)));
  const corners = [
    [0, 0],
    [width - size, 0],
    [0, height - size],
    [width - size, height - size],
  ] as const;
  const luminance = new Float32Array(corners.length);
  for (const [index, [left, top]] of corners.entries()) {
    let sum = 0;
    for (let y = top; y < top + size; y++) {
      for (let x = left; x < left + size; x++) {
        const { a, luma, spread } = pixelMetrics(data, (y * width + x) * 4);
        if (a < 240 || spread > LOW_CHROMA_SPREAD) return undefined;
        sum += luma;
      }
    }
    luminance[index] = sum / (size * size);
  }
  const min = Math.min(...luminance);
  const max = Math.max(...luminance);
  const allowedVariation = allowShadedFloor ? 50 : 24;
  const minimum = allowShadedFloor ? 145 : 175;
  if (min >= minimum && max < 232 && max - min <= allowedVariation) {
    const wall = Math.max(luminance[0] ?? max, luminance[1] ?? max);
    const floor = Math.max(luminance[2] ?? max, luminance[3] ?? max);
    return { min, max, floorMax: allowShadedFloor && wall - floor > 12 ? floor : undefined };
  }
}

/**
 * 纯像素级商品图白边检测、连通边缘去白底与紧凑包围盒计算。
 * - 从四条图像边缘发起 BFS 连通泛洪，仅抠除与边缘相连的近白色/低饱和浅灰背景，保护衣物内部白色图案/纽扣。
 * - 若四周边缘背景比例不足 60%（复杂实拍背景）或前景占比过低（纯白衣物无边界防误抠），直接安全回退原图。
 */
export function processGarmentRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { readonly allowShadedFloor?: boolean },
): GarmentRgbaProcessResult {
  if (width <= 2 || height <= 2 || data.byteLength < width * height * 4) {
    return { shouldTrimAndKey: false };
  }

  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  let borderSamples = 0;
  let borderBackdropHits = 0;
  const allowShadedFloor = options?.allowShadedFloor ?? false;
  const grey = greyBackdropRange(data, width, height, allowShadedFloor);
  const greyMax = Float32Array.from({ length: height }, (_, y) => {
    if (!grey) return 0;
    const ceiling = grey.max + (allowShadedFloor ? 25 : 8);
    if (grey.floorMax === undefined) return ceiling;
    const floorWeight = Math.min(1, Math.max(0, (y / height - 0.76) / 0.1));
    return ceiling + (grey.floorMax + 20 - ceiling) * floorWeight;
  });
  const isBackdrop = (index: number, seed = false) => {
    const { a, luma, spread } = pixelMetrics(data, index * 4);
    if (a < 16) return true;
    if (spread > LOW_CHROMA_SPREAD) return false;
    return grey
      ? luma >= grey.min - (seed ? 10 : 26) && luma <= (greyMax[Math.floor(index / width)] ?? 0)
      : luma >= (seed ? 232 : WHITE_LUMA_SOFT);
  };

  const trySeed = (x: number, y: number) => {
    const idx = y * width + x;
    if (visited[idx]) {
      return;
    }
    borderSamples += 1;
    if (isBackdrop(idx, true)) {
      borderBackdropHits += 1;
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    trySeed(x, 0);
    trySeed(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(0, y);
    trySeed(width - 1, y);
  }

  if (borderSamples === 0 || borderBackdropHits / borderSamples < MIN_BORDER_BACKDROP_RATIO) {
    return { shouldTrimAndKey: false };
  }

  while (head < tail) {
    const idx = queue[head++] ?? 0;
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0) {
      const left = idx - 1;
      if (!visited[left] && isBackdrop(left)) {
        visited[left] = 1;
        queue[tail++] = left;
      }
    }
    if (x + 1 < width) {
      const right = idx + 1;
      if (!visited[right] && isBackdrop(right)) {
        visited[right] = 1;
        queue[tail++] = right;
      }
    }
    if (y > 0) {
      const up = idx - width;
      if (!visited[up] && isBackdrop(up)) {
        visited[up] = 1;
        queue[tail++] = up;
      }
    }
    if (y + 1 < height) {
      const down = idx + width;
      if (!visited[down] && isBackdrop(down)) {
        visited[down] = 1;
        queue[tail++] = down;
      }
    }
  }

  // 中心躯干对比度与连通性守卫：若中心主体大部分连通至边缘背景且与背景色差极小（纯白/米白/浅灰衣物），直接安全回退原图
  const cX0 = Math.floor(width * 0.3);
  const cX1 = Math.max(cX0 + 1, Math.ceil(width * 0.7));
  const cY0 = Math.floor(height * 0.3);
  const cY1 = Math.max(cY0 + 1, Math.ceil(height * 0.7));
  let borderR = 0;
  let borderG = 0;
  let borderB = 0;
  let borderVisitedCount = 0;
  for (let x = 0; x < width; x++) {
    for (const y of [0, height - 1]) {
      const idx = y * width + x;
      if (visited[idx]) {
        borderR += data[idx * 4] ?? 0;
        borderG += data[idx * 4 + 1] ?? 0;
        borderB += data[idx * 4 + 2] ?? 0;
        borderVisitedCount += 1;
      }
    }
  }
  const avgBorderR = borderVisitedCount > 0 ? borderR / borderVisitedCount : 250;
  const avgBorderG = borderVisitedCount > 0 ? borderG / borderVisitedCount : 250;
  const avgBorderB = borderVisitedCount > 0 ? borderB / borderVisitedCount : 250;

  let centerPixels = 0;
  let centerVisited = 0;
  let centerR = 0;
  let centerG = 0;
  let centerB = 0;
  for (let y = cY0; y < cY1; y++) {
    for (let x = cX0; x < cX1; x++) {
      const idx = y * width + x;
      centerPixels += 1;
      if (visited[idx]) {
        centerVisited += 1;
      }
      centerR += data[idx * 4] ?? 0;
      centerG += data[idx * 4 + 1] ?? 0;
      centerB += data[idx * 4 + 2] ?? 0;
    }
  }
  if (centerPixels > 0) {
    const avgCenterR = centerR / centerPixels;
    const avgCenterG = centerG / centerPixels;
    const avgCenterB = centerB / centerPixels;
    const colorDiff = Math.sqrt(
      (avgCenterR - avgBorderR) ** 2 +
        (avgCenterG - avgBorderG) ** 2 +
        (avgCenterB - avgBorderB) ** 2,
    );
    if (
      centerVisited / centerPixels > MAX_CENTER_BACKDROP_RATIO &&
      colorDiff < MIN_CENTER_BORDER_CONTRAST
    ) {
      return { shouldTrimAndKey: false };
    }
  }

  // 先在独立 alpha 数组上进行羽化与覆盖校验，未通过守卫则不污染输入 buffer
  const featheredAlpha = new Uint8ClampedArray(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    if (visited[i]) {
      featheredAlpha[i] = 0;
      continue;
    }
    const baseAlpha = data[i * 4 + 3] ?? 0;
    const x = i % width;
    const y = (i - x) / width;
    const touchesBackdrop =
      (x > 0 && visited[i - 1] === 1) ||
      (x + 1 < width && visited[i + 1] === 1) ||
      (y > 0 && visited[i - width] === 1) ||
      (y + 1 < height && visited[i + width] === 1);
    if (touchesBackdrop) {
      const { luma, spread } = pixelMetrics(data, i * 4);
      if (baseAlpha > 0 && luma >= WHITE_LUMA_SOFT && spread <= SOFT_CHROMA_SPREAD) {
        const ratio = Math.min(
          1,
          Math.max(0, (WHITE_LUMA_SOLID - luma) / (WHITE_LUMA_SOLID - 216)),
        );
        featheredAlpha[i] = Math.round(baseAlpha * ratio);
        continue;
      }
    }
    featheredAlpha[i] = baseAlpha;
  }

  // Soften the two pixels inside the keyed edge. Pale mixed pixels on the first
  // ring are background spill, including the thin highlight under a dark hem.
  const cleanedAlpha = featheredAlpha.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const alpha = featheredAlpha[i] ?? 0;
      if (alpha === 0) continue;
      const nearEdge =
        (x > 0 && featheredAlpha[i - 1] === 0) ||
        (x + 1 < width && featheredAlpha[i + 1] === 0) ||
        (y > 0 && featheredAlpha[i - width] === 0) ||
        (y + 1 < height && featheredAlpha[i + width] === 0);
      if (nearEdge) {
        const { luma, spread } = pixelMetrics(data, i * 4);
        const matte = grey ? luma >= grey.min - 44 && luma <= (greyMax[y] ?? 0) : luma >= 210;
        cleanedAlpha[i] = matte && spread <= SOFT_CHROMA_SPREAD ? 0 : alpha * 0.4;
      } else if (
        (x > 1 && featheredAlpha[i - 2] === 0) ||
        (x + 2 < width && featheredAlpha[i + 2] === 0) ||
        (y > 1 && featheredAlpha[i - 2 * width] === 0) ||
        (y + 2 < height && featheredAlpha[i + 2 * width] === 0)
      ) {
        cleanedAlpha[i] = alpha * 0.82;
      }
    }
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let foregroundCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const alpha = cleanedAlpha[idx] ?? 0;
      if (!visited[idx] && alpha > 8) {
        foregroundCount += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY || foregroundCount / totalPixels < MIN_FOREGROUND_RATIO) {
    return { shouldTrimAndKey: false };
  }

  const cropWidth = maxX - minX + 1;
  const cropHeight = maxY - minY + 1;
  if (
    cropWidth < 4 ||
    cropHeight < 4 ||
    cropWidth < width * MIN_CROP_SPAN_RATIO ||
    cropHeight < height * MIN_CROP_SPAN_RATIO ||
    foregroundCount / (cropWidth * cropHeight) < MIN_CROP_FILL_RATIO
  ) {
    return { shouldTrimAndKey: false };
  }

  // 检查保留包围盒中心 30% 是否实质被镂空（防止只剩外缘暗线/投影/局部 Logo）
  const kX0 = minX + Math.floor(cropWidth * 0.35);
  const kX1 = Math.max(kX0 + 1, minX + Math.ceil(cropWidth * 0.65));
  const kY0 = minY + Math.floor(cropHeight * 0.35);
  const kY1 = Math.max(kY0 + 1, minY + Math.ceil(cropHeight * 0.65));
  let innerCount = 0;
  let innerOpaque = 0;
  for (let y = kY0; y < kY1; y++) {
    for (let x = kX0; x < kX1; x++) {
      const idx = y * width + x;
      innerCount += 1;
      if (!visited[idx] && (cleanedAlpha[idx] ?? 0) > 8) {
        innerOpaque += 1;
      }
    }
  }
  if (innerCount > 0 && innerOpaque / innerCount < MIN_CROP_CENTER_OPACITY_RATIO) {
    return { shouldTrimAndKey: false };
  }

  for (let i = 0; i < totalPixels; i++) {
    data[i * 4 + 3] = cleanedAlpha[i] ?? 0;
  }

  return {
    shouldTrimAndKey: true,
    crop: { minX, minY, maxX, maxY, width: cropWidth, height: cropHeight },
    backgroundMask: visited,
  };
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("garment_image_load_failed"));
    img.src = src;
  });
}

function fallbackUrl(srcUrlOrBlob: string | Blob): string | undefined {
  if (typeof srcUrlOrBlob === "string") {
    return srcUrlOrBlob;
  }
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(srcUrlOrBlob);
  }
  return undefined;
}

/**
 * 裁除白底/浅灰底商品图四周多余留白，并将边缘连通的近白背景置为透明 PNG ObjectURL。
 * 遇到复杂实拍背景或非浏览器 Canvas 环境时，安全回退原图不破坏前景。
 */
export async function trimAndKeyGarmentImage(
  srcUrlOrBlob: string | Blob,
  options?: { readonly preserveFrame?: boolean },
): Promise<string | undefined> {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return fallbackUrl(srcUrlOrBlob);
  }

  let tempBlobUrl: string | undefined;
  let loadSrc: string;
  if (typeof srcUrlOrBlob === "string") {
    loadSrc = srcUrlOrBlob;
  } else {
    tempBlobUrl = URL.createObjectURL(srcUrlOrBlob);
    loadSrc = tempBlobUrl;
  }

  try {
    const img = await loadImageElement(loadSrc);
    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;
    if (naturalWidth <= 0 || naturalHeight <= 0) {
      return fallbackUrl(srcUrlOrBlob);
    }

    const scale = Math.min(1, MAX_SCAN_EDGE / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return fallbackUrl(srcUrlOrBlob);
    }

    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const result = processGarmentRgba(imageData.data, width, height, {
      allowShadedFloor: options?.preserveFrame,
    });

    if (!result.shouldTrimAndKey || !result.crop) {
      return fallbackUrl(srcUrlOrBlob);
    }

    ctx.putImageData(imageData, 0, 0);

    let outCanvas = canvas;
    if (!options?.preserveFrame) {
      const { minX, minY, width, height } = result.crop;
      outCanvas = document.createElement("canvas");
      outCanvas.width = width;
      outCanvas.height = height;
      const outCtx = outCanvas.getContext("2d");
      if (!outCtx) return fallbackUrl(srcUrlOrBlob);
      outCtx.drawImage(canvas, minX, minY, width, height, 0, 0, width, height);
    }

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      outCanvas.toBlob((blob) => resolve(blob), "image/png");
    });
    if (!pngBlob) {
      return fallbackUrl(srcUrlOrBlob);
    }

    return URL.createObjectURL(pngBlob);
  } catch {
    return fallbackUrl(srcUrlOrBlob);
  } finally {
    if (tempBlobUrl) {
      URL.revokeObjectURL(tempBlobUrl);
    }
  }
}
