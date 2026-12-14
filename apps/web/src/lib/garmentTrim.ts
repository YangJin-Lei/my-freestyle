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
const MIN_FOREGROUND_RATIO = 0.04;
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

function isBorderSeedBackdrop(data: Uint8ClampedArray, pixelIndex: number): boolean {
  const { a, luma, spread } = pixelMetrics(data, pixelIndex * 4);
  if (a < 16) {
    return true;
  }
  return luma >= 232 && spread <= LOW_CHROMA_SPREAD;
}

function isFloodFillBackdrop(data: Uint8ClampedArray, pixelIndex: number): boolean {
  const { a, luma, spread } = pixelMetrics(data, pixelIndex * 4);
  if (a < 16) {
    return true;
  }
  return luma >= WHITE_LUMA_SOFT && spread <= LOW_CHROMA_SPREAD;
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

  const trySeed = (x: number, y: number) => {
    const idx = y * width + x;
    if (visited[idx]) {
      return;
    }
    borderSamples += 1;
    if (isBorderSeedBackdrop(data, idx)) {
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
      if (!visited[left] && isFloodFillBackdrop(data, left)) {
        visited[left] = 1;
        queue[tail++] = left;
      }
    }
    if (x + 1 < width) {
      const right = idx + 1;
      if (!visited[right] && isFloodFillBackdrop(data, right)) {
        visited[right] = 1;
        queue[tail++] = right;
      }
    }
    if (y > 0) {
      const up = idx - width;
      if (!visited[up] && isFloodFillBackdrop(data, up)) {
        visited[up] = 1;
        queue[tail++] = up;
      }
    }
    if (y + 1 < height) {
      const down = idx + width;
      if (!visited[down] && isFloodFillBackdrop(data, down)) {
        visited[down] = 1;
        queue[tail++] = down;
      }
    }
  }

  // 对紧邻已扣除背景的一圈浅白过渡像素进行柔化 alpha 羽化，消除锯齿白边
  for (let i = 0; i < totalPixels; i++) {
    if (visited[i]) {
      data[i * 4 + 3] = 0;
      continue;
    }
    const x = i % width;
    const y = (i - x) / width;
    const touchesBackdrop =
      (x > 0 && visited[i - 1] === 1) ||
      (x + 1 < width && visited[i + 1] === 1) ||
      (y > 0 && visited[i - width] === 1) ||
      (y + 1 < height && visited[i + width] === 1);
    if (!touchesBackdrop) {
      continue;
    }
    const { a, luma, spread } = pixelMetrics(data, i * 4);
    if (a > 0 && luma >= WHITE_LUMA_SOFT && spread <= SOFT_CHROMA_SPREAD) {
      const ratio = Math.min(1, Math.max(0, (WHITE_LUMA_SOLID - luma) / (WHITE_LUMA_SOLID - 216)));
      data[i * 4 + 3] = Math.round(a * ratio);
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
      const alpha = data[idx * 4 + 3] ?? 0;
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
  if (cropWidth < 4 || cropHeight < 4) {
    return { shouldTrimAndKey: false };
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
    const result = processGarmentRgba(imageData.data, width, height);

    if (!result.shouldTrimAndKey || !result.crop) {
      return fallbackUrl(srcUrlOrBlob);
    }

    ctx.putImageData(imageData, 0, 0);

    const outCanvas = document.createElement("canvas");
    outCanvas.width = result.crop.width;
    outCanvas.height = result.crop.height;
    const outCtx = outCanvas.getContext("2d");
    if (!outCtx) {
      return fallbackUrl(srcUrlOrBlob);
    }

    outCtx.drawImage(
      canvas,
      result.crop.minX,
      result.crop.minY,
      result.crop.width,
      result.crop.height,
      0,
      0,
      result.crop.width,
      result.crop.height,
    );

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
