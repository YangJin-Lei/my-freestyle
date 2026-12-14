import { describe, expect, it } from "vitest";
import { extractExifFromBlob, parsePhotoExif } from "./exif";

interface TiffBuildOptions {
  readonly littleEndian: boolean;
  readonly make?: string;
  readonly model?: string;
  readonly orientation?: number;
  readonly focalLength35mm?: number;
  readonly focalLengthRational?: readonly [number, number];
}

function buildTiffPayload(opts: TiffBuildOptions): Uint8Array {
  const le = opts.littleEndian;
  const buf = new ArrayBuffer(512);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // TIFF header: II or MM + 0x002A + IFD0 offset (8)
  view.setUint8(0, le ? 0x49 : 0x4d);
  view.setUint8(1, le ? 0x49 : 0x4d);
  view.setUint16(2, 0x002a, le);
  view.setUint32(4, 8, le);

  const ifd0Entries: Array<{
    tag: number;
    type: number;
    count: number;
    valueBytes?: Uint8Array;
    inlineValue?: number;
    isExifPointer?: boolean;
  }> = [];

  const encoder = new TextEncoder();

  if (opts.make !== undefined) {
    const strBytes = encoder.encode(`${opts.make}\0`);
    ifd0Entries.push({ tag: 0x010f, type: 2, count: strBytes.length, valueBytes: strBytes });
  }
  if (opts.model !== undefined) {
    const strBytes = encoder.encode(`${opts.model}\0`);
    ifd0Entries.push({ tag: 0x0110, type: 2, count: strBytes.length, valueBytes: strBytes });
  }
  if (opts.orientation !== undefined) {
    ifd0Entries.push({ tag: 0x0112, type: 3, count: 1, inlineValue: opts.orientation });
  }

  const exifEntries: Array<{
    tag: number;
    type: number;
    count: number;
    inlineValue?: number;
    rational?: readonly [number, number];
  }> = [];

  if (opts.focalLengthRational !== undefined) {
    exifEntries.push({
      tag: 0x920a,
      type: 5,
      count: 1,
      rational: opts.focalLengthRational,
    });
  }
  if (opts.focalLength35mm !== undefined) {
    exifEntries.push({
      tag: 0xa405,
      type: 3,
      count: 1,
      inlineValue: opts.focalLength35mm,
    });
  }

  if (exifEntries.length > 0) {
    ifd0Entries.push({ tag: 0x8769, type: 4, count: 1, isExifPointer: true });
  }

  const ifd0Offset = 8;
  const ifd0Size = 2 + ifd0Entries.length * 12 + 4;
  let dataCursor = ifd0Offset + ifd0Size;

  // Place ExifIFD after IFD0 data area if present
  const exifIfdOffset = 256;
  const exifIfdSize = 2 + exifEntries.length * 12 + 4;
  let exifDataCursor = exifIfdOffset + exifIfdSize;

  view.setUint16(ifd0Offset, ifd0Entries.length, le);
  ifd0Entries.forEach((entry, idx) => {
    const pos = ifd0Offset + 2 + idx * 12;
    view.setUint16(pos, entry.tag, le);
    view.setUint16(pos + 2, entry.type, le);
    view.setUint32(pos + 4, entry.count, le);

    if (entry.isExifPointer) {
      view.setUint32(pos + 8, exifIfdOffset, le);
    } else if (entry.valueBytes) {
      if (entry.valueBytes.length <= 4) {
        bytes.set(entry.valueBytes, pos + 8);
      } else {
        view.setUint32(pos + 8, dataCursor, le);
        bytes.set(entry.valueBytes, dataCursor);
        dataCursor += entry.valueBytes.length;
      }
    } else if (entry.inlineValue !== undefined) {
      if (entry.type === 3) {
        view.setUint16(pos + 8, entry.inlineValue, le);
      } else {
        view.setUint32(pos + 8, entry.inlineValue, le);
      }
    }
  });
  // Next IFD = 0
  view.setUint32(ifd0Offset + 2 + ifd0Entries.length * 12, 0, le);

  if (exifEntries.length > 0) {
    view.setUint16(exifIfdOffset, exifEntries.length, le);
    exifEntries.forEach((entry, idx) => {
      const pos = exifIfdOffset + 2 + idx * 12;
      view.setUint16(pos, entry.tag, le);
      view.setUint16(pos + 2, entry.type, le);
      view.setUint32(pos + 4, entry.count, le);

      if (entry.rational) {
        view.setUint32(pos + 8, exifDataCursor, le);
        view.setUint32(exifDataCursor, entry.rational[0], le);
        view.setUint32(exifDataCursor + 4, entry.rational[1], le);
        exifDataCursor += 8;
      } else if (entry.inlineValue !== undefined) {
        view.setUint16(pos + 8, entry.inlineValue, le);
      }
    });
    view.setUint32(exifIfdOffset + 2 + exifEntries.length * 12, 0, le);
  }

  return bytes.slice(0, Math.max(dataCursor, exifDataCursor, exifIfdOffset));
}

function wrapJpegApp1(tiffBytes: Uint8Array, includePrecedingApp0 = false): ArrayBuffer {
  const exifPrefix = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // Exif\0\0
  const app1PayloadLength = 2 + exifPrefix.length + tiffBytes.length;

  const app0Segment = includePrecedingApp0
    ? new Uint8Array([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46])
    : new Uint8Array(0);

  const totalLength = 2 + app0Segment.length + 2 + app1PayloadLength + 2;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);

  let cursor = 0;
  // SOI
  out[cursor++] = 0xff;
  out[cursor++] = 0xd8;

  if (app0Segment.length > 0) {
    out.set(app0Segment, cursor);
    cursor += app0Segment.length;
  }

  // APP1 marker
  out[cursor++] = 0xff;
  out[cursor++] = 0xe1;
  view.setUint16(cursor, app1PayloadLength, false);
  cursor += 2;
  out.set(exifPrefix, cursor);
  cursor += exifPrefix.length;
  out.set(tiffBytes, cursor);
  cursor += tiffBytes.length;

  // EOI
  out[cursor++] = 0xff;
  out[cursor++] = 0xd9;

  return out.buffer;
}

function wrapWebpExif(tiffBytes: Uint8Array, withExifHeaderPrefix: boolean): ArrayBuffer {
  const prefix = withExifHeaderPrefix
    ? new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00])
    : new Uint8Array(0);
  const chunkPayloadLen = prefix.length + tiffBytes.length;
  const paddedChunkLen = chunkPayloadLen + (chunkPayloadLen % 2);
  // Also prepend a small dummy VP8X chunk to verify chunk scanning
  const vp8xChunkSize = 18; // 8-byte header + 10-byte data
  const riffSize = 4 + vp8xChunkSize + 8 + paddedChunkLen;
  const out = new Uint8Array(8 + riffSize);
  const view = new DataView(out.buffer);

  // RIFF header
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, riffSize, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  // Dummy VP8X chunk
  let cursor = 12;
  out.set([0x56, 0x50, 0x38, 0x58], cursor);
  view.setUint32(cursor + 4, 10, true);
  cursor += vp8xChunkSize;

  // EXIF chunk
  out.set([0x45, 0x58, 0x49, 0x46], cursor);
  view.setUint32(cursor + 4, chunkPayloadLen, true);
  cursor += 8;
  out.set(prefix, cursor);
  cursor += prefix.length;
  out.set(tiffBytes, cursor);

  return out.buffer;
}

describe("parsePhotoExif", () => {
  it("parses little-endian (II) JPEG APP1 EXIF metadata", () => {
    const tiff = buildTiffPayload({
      littleEndian: true,
      make: "Apple",
      model: "iPhone 15 Pro",
      orientation: 6,
      focalLength35mm: 26,
      focalLengthRational: [686, 100],
    });
    const jpeg = wrapJpegApp1(tiff, true);

    const parsed = parsePhotoExif(jpeg);
    expect(parsed).toEqual({
      hasExif: true,
      make: "Apple",
      model: "iPhone 15 Pro",
      orientation: 6,
      focalLength35mm: 26,
      focalLengthMm: 6.86,
    });
  });

  it("parses big-endian (MM) JPEG APP1 EXIF metadata", () => {
    const tiff = buildTiffPayload({
      littleEndian: false,
      make: "Apple",
      focalLength35mm: 26,
      focalLengthRational: [686, 100],
    });
    const jpeg = wrapJpegApp1(tiff, false);

    const parsed = parsePhotoExif(jpeg);
    expect(parsed).toEqual({
      hasExif: true,
      make: "Apple",
      focalLength35mm: 26,
      focalLengthMm: 6.86,
    });
  });

  it("parses WebP RIFF EXIF chunk with and without Exif\\0\\0 prefix", () => {
    const tiff = buildTiffPayload({
      littleEndian: true,
      focalLength35mm: 50,
    });

    const webpWithPrefix = wrapWebpExif(tiff, true);
    expect(parsePhotoExif(webpWithPrefix)).toEqual({
      hasExif: true,
      focalLength35mm: 50,
    });

    const webpRawTiff = wrapWebpExif(tiff, false);
    expect(parsePhotoExif(webpRawTiff)).toEqual({
      hasExif: true,
      focalLength35mm: 50,
    });
  });

  it("returns { hasExif: false } for PNG, random garbage, and empty buffers without throwing", () => {
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    expect(parsePhotoExif(pngBytes.buffer)).toEqual({ hasExif: false });

    const garbage = new Uint8Array(64);
    for (let i = 0; i < garbage.length; i++) {
      garbage[i] = (i * 73 + 19) & 0xff;
    }
    expect(parsePhotoExif(garbage.buffer)).toEqual({ hasExif: false });
    expect(parsePhotoExif(new ArrayBuffer(0))).toEqual({ hasExif: false });
  });

  it("handles truncated JPEG and malformed denominator/counts safely without throwing", () => {
    const validTiff = buildTiffPayload({
      littleEndian: true,
      make: "Apple",
      focalLength35mm: 26,
      focalLengthRational: [686, 0], // zero denominator should be skipped cleanly
    });
    const fullJpeg = new Uint8Array(wrapJpegApp1(validTiff));
    // First test zero denominator resilience on intact container
    const zeroDenResult = parsePhotoExif(fullJpeg.buffer);
    expect(zeroDenResult.hasExif).toBe(true);
    expect(zeroDenResult.focalLengthMm).toBeUndefined();
    expect(zeroDenResult.focalLength35mm).toBe(26);

    // Truncate right in the middle of APP1
    const truncated = fullJpeg.slice(0, 24);
    expect(parsePhotoExif(truncated.buffer)).toEqual({ hasExif: false });

    // Corrupt APP1 length larger than buffer
    const oversized = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x49, 0x49, 0x2a,
      0x00,
    ]);
    expect(parsePhotoExif(oversized.buffer)).toEqual({ hasExif: false });
  });

  it("extracts EXIF asynchronously via extractExifFromBlob", async () => {
    const tiff = buildTiffPayload({
      littleEndian: true,
      make: "Xiaomi",
      focalLength35mm: 35,
    });
    const jpeg = wrapJpegApp1(tiff);
    const blob = new Blob([jpeg], { type: "image/jpeg" });
    const parsed = await extractExifFromBlob(blob);
    expect(parsed).toEqual({
      hasExif: true,
      make: "Xiaomi",
      focalLength35mm: 35,
    });
  });
});
