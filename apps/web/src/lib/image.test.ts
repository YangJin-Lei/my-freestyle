import { describe, expect, it } from "vitest";
import {
  computeScaledDimensions,
  HIGH_QUALITY_JPEG,
  isLowResolutionDimensions,
  LOW_RESOLUTION_SHORT_EDGE_PX,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
} from "./image";

describe("image compression policy and low-res detection", () => {
  it("保持高清原图上限（长边 >= 1536px 且高质量 JPEG >= 0.9）", () => {
    expect(MAX_IMAGE_EDGE).toBeGreaterThanOrEqual(1536);
    expect(MAX_IMAGE_BYTES).toBeGreaterThanOrEqual(2_000_000);
    expect(HIGH_QUALITY_JPEG).toBeGreaterThanOrEqual(0.9);
  });

  it("长边未超上限时保留原始像素分辨率不降采样", () => {
    expect(computeScaledDimensions(1080, 1920)).toEqual({
      width: 1080,
      height: 1920,
      scaled: false,
    });
    expect(computeScaledDimensions(3000, 4000)).toEqual({
      width: 1536,
      height: 2048,
      scaled: true,
    });
  });

  it("短边低于 512px 时准确识别为低清人像原图", () => {
    expect(LOW_RESOLUTION_SHORT_EDGE_PX).toBe(512);
    expect(isLowResolutionDimensions(249, 401)).toBe(true);
    expect(isLowResolutionDimensions(480, 900)).toBe(true);
    expect(isLowResolutionDimensions(512, 900)).toBe(false);
    expect(isLowResolutionDimensions(1080, 1920)).toBe(false);
  });
});
