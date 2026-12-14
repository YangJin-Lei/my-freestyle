export interface PhotoExifMetadata {
  readonly focalLength35mm?: number;
  readonly focalLengthMm?: number;
  readonly make?: string;
  readonly model?: string;
  readonly orientation?: number;
  readonly hasExif: boolean;
}

const EMPTY_EXIF: PhotoExifMetadata = { hasExif: false };

const TIFF_TYPE_BYTE = 1;
const TIFF_TYPE_ASCII = 2;
const TIFF_TYPE_SHORT = 3;
const TIFF_TYPE_LONG = 4;
const TIFF_TYPE_RATIONAL = 5;
const TIFF_TYPE_SRATIONAL = 10;

const TAG_MAKE = 0x010f;
const TAG_MODEL = 0x0110;
const TAG_ORIENTATION = 0x0112;
const TAG_EXIF_IFD_POINTER = 0x8769;
const TAG_FOCAL_LENGTH = 0x920a;
const TAG_FOCAL_LENGTH_35MM = 0xa405;

const TYPE_SIZES: Record<number, number> = {
  [TIFF_TYPE_BYTE]: 1,
  [TIFF_TYPE_ASCII]: 1,
  [TIFF_TYPE_SHORT]: 2,
  [TIFF_TYPE_LONG]: 4,
  [TIFF_TYPE_RATIONAL]: 8,
  [TIFF_TYPE_SRATIONAL]: 8,
};

function inBounds(view: DataView, offset: number, length: number): boolean {
  return offset >= 0 && length >= 0 && offset + length <= view.byteLength;
}

function readAsciiString(view: DataView, offset: number, length: number): string | undefined {
  if (length <= 0 || !inBounds(view, offset, length)) {
    return undefined;
  }
  let out = "";
  for (let i = 0; i < length; i++) {
    const code = view.getUint8(offset + i);
    if (code === 0) {
      break;
    }
    if (code >= 0x20 && code <= 0x7e) {
      out += String.fromCharCode(code);
    }
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function getValueOffset(
  view: DataView,
  tiffStart: number,
  entryOffset: number,
  type: number,
  count: number,
  littleEndian: boolean,
): number | undefined {
  const unitSize = TYPE_SIZES[type];
  if (!unitSize || count <= 0) {
    return undefined;
  }
  // Guard against absurd counts from malformed TIFF files
  const totalBytes = count * unitSize;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > 65536) {
    return undefined;
  }
  if (totalBytes <= 4) {
    const inlineOffset = entryOffset + 8;
    return inBounds(view, inlineOffset, totalBytes) ? inlineOffset : undefined;
  }
  if (!inBounds(view, entryOffset + 8, 4)) {
    return undefined;
  }
  const relOffset = view.getUint32(entryOffset + 8, littleEndian);
  const absOffset = tiffStart + relOffset;
  return inBounds(view, absOffset, totalBytes) ? absOffset : undefined;
}

function readRational(
  view: DataView,
  offset: number,
  littleEndian: boolean,
  signed: boolean,
): number | undefined {
  if (!inBounds(view, offset, 8)) {
    return undefined;
  }
  const num = signed ? view.getInt32(offset, littleEndian) : view.getUint32(offset, littleEndian);
  const den = signed
    ? view.getInt32(offset + 4, littleEndian)
    : view.getUint32(offset + 4, littleEndian);
  if (den === 0) {
    return undefined;
  }
  const value = num / den;
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : undefined;
}

function readShortOrLong(
  view: DataView,
  offset: number,
  type: number,
  littleEndian: boolean,
): number | undefined {
  if (type === TIFF_TYPE_SHORT) {
    return inBounds(view, offset, 2) ? view.getUint16(offset, littleEndian) : undefined;
  }
  if (type === TIFF_TYPE_LONG) {
    return inBounds(view, offset, 4) ? view.getUint32(offset, littleEndian) : undefined;
  }
  return undefined;
}

function hasExifHeaderAt(view: DataView, offset: number): boolean {
  if (!inBounds(view, offset, 6)) {
    return false;
  }
  return (
    view.getUint8(offset) === 0x45 && // E
    view.getUint8(offset + 1) === 0x78 && // x
    view.getUint8(offset + 2) === 0x69 && // i
    view.getUint8(offset + 3) === 0x66 && // f
    view.getUint8(offset + 4) === 0x00 &&
    view.getUint8(offset + 5) === 0x00
  );
}

interface ParsedIfdState {
  focalLength35mm?: number;
  focalLengthMm?: number;
  make?: string;
  model?: string;
  orientation?: number;
  exifIfdOffset?: number;
}

function parseIfd(
  view: DataView,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean,
  isExifSubIfd: boolean,
  state: ParsedIfdState,
): void {
  if (!inBounds(view, ifdOffset, 2)) {
    return;
  }
  const entryCount = view.getUint16(ifdOffset, littleEndian);
  if (entryCount === 0 || entryCount > 512) {
    return;
  }
  const entriesStart = ifdOffset + 2;
  for (let i = 0; i < entryCount; i++) {
    const entryOffset = entriesStart + i * 12;
    if (!inBounds(view, entryOffset, 12)) {
      break;
    }
    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);
    const valueOffset = getValueOffset(view, tiffStart, entryOffset, type, count, littleEndian);
    if (valueOffset === undefined) {
      continue;
    }

    if (!isExifSubIfd) {
      if (tag === TAG_MAKE && type === TIFF_TYPE_ASCII) {
        state.make = readAsciiString(view, valueOffset, count);
      } else if (tag === TAG_MODEL && type === TIFF_TYPE_ASCII) {
        state.model = readAsciiString(view, valueOffset, count);
      } else if (tag === TAG_ORIENTATION) {
        const orientation = readShortOrLong(view, valueOffset, type, littleEndian);
        if (orientation !== undefined && orientation >= 1 && orientation <= 8) {
          state.orientation = orientation;
        }
      } else if (
        tag === TAG_EXIF_IFD_POINTER &&
        (type === TIFF_TYPE_LONG || type === TIFF_TYPE_SHORT)
      ) {
        const relSubOffset = readShortOrLong(view, valueOffset, type, littleEndian);
        if (relSubOffset !== undefined && relSubOffset > 0) {
          state.exifIfdOffset = tiffStart + relSubOffset;
        }
      }
    } else {
      if (tag === TAG_FOCAL_LENGTH_35MM) {
        const fl35 = readShortOrLong(view, valueOffset, type, littleEndian);
        if (fl35 !== undefined && fl35 > 0 && fl35 < 5000) {
          state.focalLength35mm = fl35;
        }
      } else if (
        tag === TAG_FOCAL_LENGTH &&
        (type === TIFF_TYPE_RATIONAL || type === TIFF_TYPE_SRATIONAL)
      ) {
        const fl = readRational(view, valueOffset, littleEndian, type === TIFF_TYPE_SRATIONAL);
        if (fl !== undefined && fl < 5000) {
          state.focalLengthMm = fl;
        }
      }
    }
  }
}

function parseTiffExif(view: DataView, tiffStart: number): PhotoExifMetadata {
  if (!inBounds(view, tiffStart, 8)) {
    return EMPTY_EXIF;
  }
  const b0 = view.getUint8(tiffStart);
  const b1 = view.getUint8(tiffStart + 1);
  let littleEndian: boolean;
  if (b0 === 0x49 && b1 === 0x49) {
    littleEndian = true; // II
  } else if (b0 === 0x4d && b1 === 0x4d) {
    littleEndian = false; // MM
  } else {
    return EMPTY_EXIF;
  }

  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) {
    return EMPTY_EXIF;
  }

  const ifd0RelOffset = view.getUint32(tiffStart + 4, littleEndian);
  if (ifd0RelOffset < 8) {
    return EMPTY_EXIF;
  }
  const ifd0Offset = tiffStart + ifd0RelOffset;
  const state: ParsedIfdState = {};

  parseIfd(view, tiffStart, ifd0Offset, littleEndian, false, state);

  if (
    state.exifIfdOffset !== undefined &&
    state.exifIfdOffset !== ifd0Offset &&
    inBounds(view, state.exifIfdOffset, 2)
  ) {
    parseIfd(view, tiffStart, state.exifIfdOffset, littleEndian, true, state);
  }

  const hasFields =
    state.focalLength35mm !== undefined ||
    state.focalLengthMm !== undefined ||
    state.make !== undefined ||
    state.model !== undefined ||
    state.orientation !== undefined;

  if (!hasFields) {
    return EMPTY_EXIF;
  }

  return {
    ...(state.focalLength35mm !== undefined ? { focalLength35mm: state.focalLength35mm } : {}),
    ...(state.focalLengthMm !== undefined ? { focalLengthMm: state.focalLengthMm } : {}),
    ...(state.make !== undefined ? { make: state.make } : {}),
    ...(state.model !== undefined ? { model: state.model } : {}),
    ...(state.orientation !== undefined ? { orientation: state.orientation } : {}),
    hasExif: true,
  };
}

function parseJpegExif(view: DataView): PhotoExifMetadata {
  let offset = 2; // Skip 0xFF 0xD8 SOI
  while (inBounds(view, offset, 2)) {
    const prefix = view.getUint8(offset);
    if (prefix !== 0xff) {
      break;
    }
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) {
      offset += 1;
    }
    if (offset >= view.byteLength) {
      break;
    }
    const marker = view.getUint8(offset);
    offset += 1;

    // Standalone markers (TEM, RST0..RST7, SOI, EOI) or SOS (start of image stream)
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (!inBounds(view, offset, 2)) {
      break;
    }
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || !inBounds(view, offset, segmentLength)) {
      break;
    }

    // APP1 marker (0xE1) carrying Exif\0\0
    if (marker === 0xe1 && segmentLength >= 8) {
      const payloadStart = offset + 2;
      if (hasExifHeaderAt(view, payloadStart)) {
        const tiffStart = payloadStart + 6;
        const parsed = parseTiffExif(view, tiffStart);
        if (parsed.hasExif) {
          return parsed;
        }
      }
    }

    offset += segmentLength;
  }
  return EMPTY_EXIF;
}

function matchesFourCc(view: DataView, offset: number, chars: string): boolean {
  if (!inBounds(view, offset, 4)) {
    return false;
  }
  return (
    view.getUint8(offset) === chars.charCodeAt(0) &&
    view.getUint8(offset + 1) === chars.charCodeAt(1) &&
    view.getUint8(offset + 2) === chars.charCodeAt(2) &&
    view.getUint8(offset + 3) === chars.charCodeAt(3)
  );
}

function parseWebpExif(view: DataView): PhotoExifMetadata {
  if (
    !inBounds(view, 0, 12) ||
    !matchesFourCc(view, 0, "RIFF") ||
    !matchesFourCc(view, 8, "WEBP")
  ) {
    return EMPTY_EXIF;
  }
  let offset = 12;
  while (inBounds(view, offset, 8)) {
    const chunkSize = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (!inBounds(view, dataStart, chunkSize)) {
      break;
    }
    if (matchesFourCc(view, offset, "EXIF") && chunkSize >= 8) {
      const tiffStart = hasExifHeaderAt(view, dataStart) ? dataStart + 6 : dataStart;
      const parsed = parseTiffExif(view, tiffStart);
      if (parsed.hasExif) {
        return parsed;
      }
    }
    const paddedSize = chunkSize + (chunkSize % 2);
    offset = dataStart + paddedSize;
  }
  return EMPTY_EXIF;
}

export function parsePhotoExif(buffer: ArrayBuffer): PhotoExifMetadata {
  try {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12) {
      return EMPTY_EXIF;
    }
    const view = new DataView(buffer);
    // JPEG SOI: FF D8
    if (view.getUint8(0) === 0xff && view.getUint8(1) === 0xd8) {
      return parseJpegExif(view);
    }
    // WebP RIFF/WEBP
    if (matchesFourCc(view, 0, "RIFF") && matchesFourCc(view, 8, "WEBP")) {
      return parseWebpExif(view);
    }
    return EMPTY_EXIF;
  } catch {
    return EMPTY_EXIF;
  }
}

export async function extractExifFromBlob(blob: Blob): Promise<PhotoExifMetadata> {
  try {
    // EXIF header typically lives within the first 256 KB, though some WebPs place EXIF near tail.
    const buffer = await blob.arrayBuffer();
    return parsePhotoExif(buffer);
  } catch {
    return EMPTY_EXIF;
  }
}
