export const MAX_IMAGE_EDGE = 2048;
export const MAX_IMAGE_BYTES = 2_500_000;
export const HIGH_QUALITY_JPEG = 0.92;
export const LOW_RESOLUTION_SHORT_EDGE_PX = 512;

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge = MAX_IMAGE_EDGE,
): { width: number; height: number; scaled: boolean } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge || longest <= 0) {
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      scaled: false,
    };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scaled: true,
  };
}

export function isLowResolutionDimensions(width: number, height: number): boolean {
  return Math.min(width, height) < LOW_RESOLUTION_SHORT_EDGE_PX;
}

function encodeCanvasBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality?: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("image_convert_failed"))),
      mime,
      quality,
    );
  });
}

export async function prepareImageBlob(blob: Blob): Promise<Blob> {
  if (blob.size <= MAX_IMAGE_BYTES) {
    return blob;
  }

  const bitmap = await createImageBitmap(blob);
  const { width, height, scaled } = computeScaledDimensions(
    bitmap.width,
    bitmap.height,
    MAX_IMAGE_EDGE,
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    return blob;
  }
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  if (blob.type === "image/png") {
    const pngBlob = await encodeCanvasBlob(canvas, "image/png");
    if (pngBlob.size <= MAX_IMAGE_BYTES) {
      return pngBlob;
    }
  }

  const jpegBlob = await encodeCanvasBlob(canvas, "image/jpeg", HIGH_QUALITY_JPEG);
  if (!scaled && jpegBlob.size >= blob.size) {
    return blob;
  }
  return jpegBlob;
}
