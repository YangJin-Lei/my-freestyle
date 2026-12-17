import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { EvaluatorImage } from "../../packages/core/src/index";

export interface ImageDimensions {
  readonly mime: "image/png" | "image/jpeg" | "image/webp";
  readonly width: number;
  readonly height: number;
}

export const maxImageBytes = 25 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function rotatedTiff(bytes: Buffer) {
  if (bytes.length < 8) return false;
  const endian = bytes.toString("ascii", 0, 2);
  if (endian !== "II" && endian !== "MM") return false;
  const short = (at: number) => (endian === "II" ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at));
  const long = (at: number) => (endian === "II" ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at));
  if (short(2) !== 42) return false;
  const offset = long(4);
  if (offset + 2 > bytes.length) return false;
  for (
    let entry = offset + 2, i = 0;
    i < short(offset) && entry + 12 <= bytes.length;
    i++, entry += 12
  ) {
    if (short(entry) === 0x0112 && short(entry + 2) === 3 && long(entry + 4) === 1) {
      const orientation = short(entry + 8);
      return orientation >= 5 && orientation <= 8;
    }
  }
  return false;
}

function jpegDimensions(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return undefined;
  let width = 0;
  let height = 0;
  let rotated = false;
  for (let at = 2; at + 4 <= bytes.length; ) {
    if (bytes[at++] !== 0xff) break;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++] ?? 0;
    if (marker === 0xda || marker === 0xd9 || at + 2 > bytes.length) break;
    const size = bytes.readUInt16BE(at);
    if (size < 2 || at + size > bytes.length) break;
    if (marker === 0xe1 && bytes.toString("ascii", at + 2, at + 8) === "Exif\0\0") {
      rotated = rotatedTiff(bytes.subarray(at + 8, at + size));
    }
    if (size >= 7 && marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      height = bytes.readUInt16BE(at + 3);
      width = bytes.readUInt16BE(at + 5);
    }
    at += size;
  }
  if (width && height)
    return {
      mime: "image/jpeg",
      width: rotated ? height : width,
      height: rotated ? width : height,
    };
}

function webpDimensions(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP")
    return undefined;
  let width = 0;
  let height = 0;
  let rotated = false;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const kind = bytes.toString("ascii", at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    const start = at + 8;
    if (start + length > bytes.length) break;
    if (kind === "VP8X" && length >= 10) {
      width = 1 + bytes.readUIntLE(start + 4, 3);
      height = 1 + bytes.readUIntLE(start + 7, 3);
    } else if (!width && kind === "VP8L" && length >= 5 && bytes[start] === 0x2f) {
      const flags = bytes.readUInt32LE(start + 1);
      width = 1 + (flags & 0x3fff);
      height = 1 + ((flags >>> 14) & 0x3fff);
    } else if (
      !width &&
      kind === "VP8 " &&
      length >= 10 &&
      bytes.readUIntBE(start + 3, 3) === 0x9d012a
    ) {
      width = bytes.readUInt16LE(start + 6) & 0x3fff;
      height = bytes.readUInt16LE(start + 8) & 0x3fff;
    } else if (kind === "EXIF") {
      const prefix = bytes.toString("ascii", start, start + 6) === "Exif\0\0" ? 6 : 0;
      rotated = rotatedTiff(bytes.subarray(start + prefix, start + length));
    }
    at = start + length + (length % 2);
  }
  if (width && height)
    return {
      mime: "image/webp",
      width: rotated ? height : width,
      height: rotated ? width : height,
    };
}

export function imageDimensions(bytes: Buffer): ImageDimensions {
  if (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(pngSignature) &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString("ascii", 12, 16) === "IHDR"
  ) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width && height) return { mime: "image/png", width, height };
  }
  const dimensions = jpegDimensions(bytes) ?? webpDimensions(bytes);
  if (!dimensions) throw new Error("invalid_image_header");
  return dimensions;
}

export async function readImage(file: string) {
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxImageBytes) throw new Error("invalid_image_size");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length) throw new Error("image_changed_during_read");
    return {
      bytes,
      ...imageDimensions(bytes),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    await handle.close();
  }
}

export function toEvaluatorImage(bytes: Buffer, mime: string): EvaluatorImage {
  return { imageBase64: bytes.toString("base64"), mime };
}

export function decodeSheet(value: string): Buffer {
  const base64 = value.replace(/^data:image\/png;base64,/i, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error("invalid_contact_sheet_base64");
  const bytes = Buffer.from(base64, "base64");
  if (imageDimensions(bytes).mime !== "image/png") throw new Error("invalid_contact_sheet_png");
  return bytes;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

export function blindGallery(png: Buffer, columns: number): Buffer {
  const { width, height, mime } = imageDimensions(png);
  // The evaluator places its objective labels in a separate strip below the gallery.
  const blindHeight = 1218;
  const bytesPerPixel = png[25] === 2 ? 3 : png[25] === 6 ? 4 : 0;
  if (
    mime !== "image/png" ||
    width !== 48 + columns * 600 + (columns - 1) * 16 ||
    ![1284, 1297].includes(height) ||
    png[24] !== 8 ||
    png[28] !== 0 ||
    !bytesPerPixel
  )
    throw new Error("unsupported_blind_sheet_layout");
  const fields = Buffer.from(png.subarray(16, 29));
  fields.writeUInt32BE(blindHeight, 4);
  const idat: Buffer[] = [];
  for (let start = 8; start + 12 <= png.length; ) {
    const length = png.readUInt32BE(start);
    const end = start + length + 12;
    if (end > png.length) throw new Error("invalid_sheet_chunk");
    if (png.toString("ascii", start + 4, start + 8) === "IDAT") {
      idat.push(png.subarray(start + 8, end - 4));
    }
    start = end;
  }
  const stride = 1 + width * bytesPerPixel;
  const pixels = inflateSync(Buffer.concat(idat), { maxOutputLength: height * stride });
  if (pixels.length !== height * stride) throw new Error("invalid_sheet_pixels");
  return Buffer.concat([
    pngSignature,
    pngChunk("IHDR", fields),
    pngChunk("IDAT", deflateSync(pixels.subarray(0, blindHeight * stride))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
