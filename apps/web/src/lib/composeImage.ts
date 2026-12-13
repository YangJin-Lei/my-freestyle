import { assetUrl } from "../api";
import { getPhoto } from "./photoStore";

const WIDTH = 1080;
const HEIGHT = 1440;
const FONT = "'PingFang SC', 'Microsoft YaHei', sans-serif";

export interface OutfitLayerImage {
  photoId?: string;
  assetId?: string;
  label: string;
  x: number;
  y: number;
}

export interface MirrorCompositeLayer {
  readonly photoId?: string;
  readonly assetId?: string;
  readonly label: string;
  readonly centerX: number;
  readonly topY: number;
  readonly widthRatio: number;
  readonly heightRatio: number;
}

async function loadBitmap(
  photoId: string | undefined,
  assetId?: string,
): Promise<ImageBitmap | undefined> {
  if (photoId) {
    const record = await getPhoto(photoId);
    if (record) {
      return await createImageBitmap(record.blob);
    }
  }
  if (assetId) {
    const response = await fetch(assetUrl(assetId));
    if (response.ok) {
      return await createImageBitmap(await response.blob());
    }
  }
  return undefined;
}

function drawCover(
  context: CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const scale = Math.max(width / bitmap.width, height / bitmap.height);
  const drawWidth = bitmap.width * scale;
  const drawHeight = bitmap.height * scale;
  context.drawImage(
    bitmap,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function drawBadge(context: CanvasRenderingContext2D, text: string): void {
  context.fillStyle = "rgba(17, 17, 17, 0.82)";
  context.fillRect(40, 40, 300, 56);
  context.fillStyle = "#fff";
  context.font = `400 24px ${FONT}`;
  context.fillText(text, 60, 76);
}

function drawPanel(context: CanvasRenderingContext2D, title: string, note: string): void {
  context.fillStyle = "rgba(255, 255, 255, 0.94)";
  context.fillRect(0, HEIGHT - 180, WIDTH, 180);
  context.fillStyle = "#111";
  context.font = `600 40px ${FONT}`;
  context.fillText(title, 56, HEIGHT - 104);
  context.fillStyle = "#777";
  context.font = `400 26px ${FONT}`;
  context.fillText(note, 56, HEIGHT - 52);
}

function createCanvas(): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("canvas_unavailable");
  }
  context.fillStyle = "#f4f4f4";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  return { canvas, context };
}

function toJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("image_convert_failed"))),
      "image/jpeg",
      0.85,
    );
  });
}

export async function composePairPreview(options: {
  title: string;
  note: string;
  backgroundPhotoId?: string;
  insetPhotoId?: string;
  insetLabel: string;
}): Promise<Blob> {
  const { canvas, context } = createCanvas();

  const background = await loadBitmap(options.backgroundPhotoId);
  if (background) {
    drawCover(context, background, 0, 0, WIDTH, HEIGHT);
    background.close();
  } else {
    context.fillStyle = "#999";
    context.font = `400 32px ${FONT}`;
    context.textAlign = "center";
    context.fillText("缺少本人照片", WIDTH / 2, HEIGHT / 2);
    context.textAlign = "start";
  }

  const inset = await loadBitmap(options.insetPhotoId);
  if (inset) {
    const insetWidth = 300;
    const insetHeight = 400;
    const insetX = WIDTH - insetWidth - 48;
    const insetY = 72;
    context.fillStyle = "#fff";
    context.fillRect(insetX - 8, insetY - 8, insetWidth + 16, insetHeight + 16);
    drawCover(context, inset, insetX, insetY, insetWidth, insetHeight);
    inset.close();
    context.fillStyle = "#fff";
    context.fillRect(insetX, insetY + insetHeight + 8, insetWidth, 44);
    context.fillStyle = "#333";
    context.font = `400 22px ${FONT}`;
    context.fillText(options.insetLabel, insetX + 10, insetY + insetHeight + 38);
  }

  drawBadge(context, "示意图 · 占位");
  drawPanel(context, options.title, options.note);
  return await toJpeg(canvas);
}

export async function composeOutfitPreview(options: {
  title: string;
  note: string;
  backgroundPhotoId: string;
  layers: OutfitLayerImage[];
}): Promise<Blob> {
  const { canvas, context } = createCanvas();

  const background = await loadBitmap(options.backgroundPhotoId);
  if (background) {
    drawCover(context, background, 0, 0, WIDTH, HEIGHT);
    background.close();
  } else {
    context.fillStyle = "#999";
    context.font = `400 32px ${FONT}`;
    context.textAlign = "center";
    context.fillText("缺少全身照片", WIDTH / 2, HEIGHT / 2);
    context.textAlign = "start";
  }

  for (const layer of options.layers) {
    const x = Math.min(Math.max(layer.x, 0), 1) * WIDTH;
    const y = Math.min(Math.max(layer.y, 0), 1) * HEIGHT;
    const bitmap = await loadBitmap(layer.photoId, layer.assetId);
    if (bitmap) {
      const size = 180;
      context.fillStyle = "#fff";
      context.fillRect(x - size / 2 - 6, y - size / 2 - 6, size + 12, size + 12);
      drawCover(context, bitmap, x - size / 2, y - size / 2, size, size);
      bitmap.close();
    } else {
      context.fillStyle = "rgba(17, 17, 17, 0.86)";
      context.fillRect(x - 110, y - 30, 220, 60);
      context.fillStyle = "#fff";
      context.font = `400 24px ${FONT}`;
      context.textAlign = "center";
      context.fillText(layer.label, x, y + 9);
      context.textAlign = "start";
    }
  }

  drawBadge(context, "示意图 · 占位");
  drawPanel(context, options.title, options.note);
  return await toJpeg(canvas);
}

/**
 * 导出无文字/无水印的等比例拖拽合成底图，保留人像真实画幅比供服务端生图对齐比例。
 */
export async function composeMirrorComposite(options: {
  backgroundPhotoId: string;
  targetWidth?: number;
  targetHeight?: number;
  layers: readonly MirrorCompositeLayer[];
}): Promise<Blob> {
  const background = await loadBitmap(options.backgroundPhotoId);
  const targetWidth =
    options.targetWidth && options.targetWidth > 0
      ? Math.round(options.targetWidth)
      : background
        ? background.width
        : WIDTH;
  const targetHeight =
    options.targetHeight && options.targetHeight > 0
      ? Math.round(options.targetHeight)
      : background
        ? background.height
        : HEIGHT;

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    background?.close();
    throw new Error("canvas_unavailable");
  }

  context.fillStyle = "#f4f4f4";
  context.fillRect(0, 0, targetWidth, targetHeight);

  if (background) {
    context.drawImage(background, 0, 0, targetWidth, targetHeight);
    background.close();
  }

  for (const layer of options.layers) {
    const drawWidth = Math.max(24, layer.widthRatio * targetWidth);
    const drawHeight = Math.max(24, layer.heightRatio * targetHeight);
    const left = layer.centerX * targetWidth - drawWidth / 2;
    const top = layer.topY * targetHeight;
    const bitmap = await loadBitmap(layer.photoId, layer.assetId);
    if (bitmap) {
      context.save();
      context.globalAlpha = 0.88;
      const scale = Math.min(drawWidth / bitmap.width, drawHeight / bitmap.height);
      const fitWidth = bitmap.width * scale;
      const fitHeight = bitmap.height * scale;
      context.drawImage(
        bitmap,
        left + (drawWidth - fitWidth) / 2,
        top + (drawHeight - fitHeight) / 2,
        fitWidth,
        fitHeight,
      );
      context.restore();
      bitmap.close();
    } else {
      context.save();
      context.strokeStyle = "rgba(17, 17, 17, 0.72)";
      context.lineWidth = Math.max(2, Math.round(targetWidth / 360));
      context.fillStyle = "rgba(255, 255, 255, 0.36)";
      context.fillRect(left, top, drawWidth, drawHeight);
      context.strokeRect(left, top, drawWidth, drawHeight);
      context.fillStyle = "#111";
      context.font = `500 ${Math.max(18, Math.round(targetWidth / 45))}px ${FONT}`;
      context.textAlign = "center";
      context.fillText(layer.label, left + drawWidth / 2, top + drawHeight / 2);
      context.restore();
    }
  }

  return await toJpeg(canvas);
}
