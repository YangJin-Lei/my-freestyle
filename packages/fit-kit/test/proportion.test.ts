import { describe, expect, it } from "vitest";
import { calibrateGarmentProportion } from "../src/index";

describe("calibrateGarmentProportion", () => {
  it("9:16 全身照精确计算比例尺、渲染占比与腰线下方 14cm 衣摆落点", () => {
    const result = calibrateGarmentProportion({
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: {
        headTopY: 0.08,
        footBottomY: 0.92,
        shoulderLeftX: 0.34,
        shoulderRightX: 0.66,
      },
      body: {
        heightCm: 170,
        shoulderCm: 40,
        chestCm: 92,
        torsoLengthCm: 42,
      },
      garment: {
        garmentLengthCm: 56,
        garmentShoulderCm: 44,
        garmentChestCm: 100,
      },
    });

    // bodyHeightPx = (0.92 - 0.08) * 1920 = 1612.8; pxPerCmY = 1612.8 / 170 = 9.4871
    expect(result.mode).toBe("full_body");
    expect(result.confidence).toBe("high");
    expect(result.pxPerCmY).toBeCloseTo(9.4871, 3);
    // shoulderPxX = 0.32 * 1080 = 345.6; pxPerCmX = 345.6 / 40 = 8.64
    expect(result.pxPerCmX).toBeCloseTo(8.64, 3);
    expect(result.overlayHeightRatio).toBeCloseTo((56 * (1612.8 / 170)) / 1920, 4);
    expect(result.overlayWidthRatio).toBeCloseTo((50 * 8.64) / 1080, 4);
    expect(result.shoulderWidthRatio).toBeCloseTo(0.32 * (44 / 40), 4);
    expect(result.hemOffsetFromWaistCm).toBe(14);
    expect(result.hemPlacementDescription).toBe("衣摆位于腰线下方约 14cm，覆盖臀部上缘");
    expect(result.warnings).toEqual([]);
  });

  it("3:4 半身照缺少头脚锚点时自动回退躯干比例并降低置信度", () => {
    const result = calibrateGarmentProportion({
      photo: { imageWidth: 900, imageHeight: 1200 },
      anchors: {
        shoulderY: 0.22,
        hipY: 0.72,
        shoulderLeftX: 0.3,
        shoulderRightX: 0.7,
      },
      body: {
        heightCm: 170,
        shoulderCm: 40,
      },
      garment: {
        garmentLengthCm: 64,
        garmentShoulderCm: 46,
        garmentChestCm: 108,
      },
    });

    expect(result.mode).toBe("half_body_torso");
    expect(result.confidence).toBe("medium");
    expect(result.confidenceScore).toBeLessThan(0.8);
    // torsoPx = 0.5 * 1200 = 600; shoulderToHipCm = 170 * 0.35 = 59.5
    expect(result.pxPerCmY).toBeCloseTo(600 / 59.5, 3);
    expect(result.anchor.topY).toBe(0.22);
    expect(result.anchor.centerX).toBeCloseTo(0.5, 5);
    expect(result.hemOffsetFromWaistCm).toBeGreaterThan(20);
    expect(result.warnings).toEqual([]);
  });

  it("同一件衣服在不同身高用户下产出确定性差异化衣摆落点", () => {
    const common = {
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: { headTopY: 0.1, footBottomY: 0.9 },
      garment: {
        garmentLengthCm: 60,
        garmentShoulderCm: 44,
        garmentChestCm: 100,
      },
    };

    const shorter = calibrateGarmentProportion({
      ...common,
      body: { heightCm: 158 },
    });
    const taller = calibrateGarmentProportion({
      ...common,
      body: { heightCm: 185 },
    });

    expect(shorter.overlayHeightRatio).toBeGreaterThan(taller.overlayHeightRatio);
    expect(shorter.hemOffsetFromWaistCm).toBeGreaterThan(taller.hemOffsetFromWaistCm);
    expect(shorter.hemPlacementDescription).toContain("覆盖臀部");

    const cropTop = calibrateGarmentProportion({
      ...common,
      body: { heightCm: 175, torsoLengthCm: 43 },
      garment: { garmentLengthCm: 38, garmentShoulderCm: 40, garmentChestCm: 92 },
    });
    expect(cropTop.hemOffsetFromWaistCm).toBe(-5);
    expect(cropTop.hemPlacementDescription).toContain("腰线上方约 5cm");
  });

  it("9:16 与 3:4 画幅下保持真实物理高宽比一致", () => {
    const base = {
      anchors: { headTopY: 0.1, footBottomY: 0.9 },
      body: { heightCm: 175 },
      garment: { garmentLengthCm: 70, garmentShoulderCm: 46, garmentChestCm: 104 },
    };

    const portrait916 = calibrateGarmentProportion({
      ...base,
      photo: { imageWidth: 1080, imageHeight: 1920 },
    });
    const portrait34 = calibrateGarmentProportion({
      ...base,
      photo: { imageWidth: 1200, imageHeight: 1600 },
    });

    const aspect916 =
      (portrait916.overlayWidthRatio * 1080) / (portrait916.overlayHeightRatio * 1920);
    const aspect34 = (portrait34.overlayWidthRatio * 1200) / (portrait34.overlayHeightRatio * 1600);
    expect(aspect916).toBeCloseTo(52 / 70, 4);
    expect(aspect34).toBeCloseTo(52 / 70, 4);
  });

  it("字段缺失时逐级降级至肩宽/头肩估算并给出明确告警", () => {
    const shoulderOnly = calibrateGarmentProportion({
      photo: { imageWidth: 800, imageHeight: 1000 },
      anchors: { shoulderLeftX: 0.25, shoulderRightX: 0.75 },
      body: { heightCm: 172 },
      garment: { garmentLengthCm: 66, garmentShoulderCm: 46, garmentChestCm: 106 },
    });

    expect(shoulderOnly.mode).toBe("half_body_shoulder");
    expect(shoulderOnly.confidence).toBe("low");
    expect(
      shoulderOnly.warnings.some((w) => w.startsWith("missing_shoulder_width_fallback:")),
    ).toBe(true);
    expect(shoulderOnly.warnings.some((w) => w.startsWith("missing_vertical_anchor_y:"))).toBe(
      true,
    );

    const headShoulderOnly = calibrateGarmentProportion({
      photo: { imageWidth: 800, imageHeight: 1000 },
      anchors: { headTopY: 0.1, shoulderY: 0.35 },
      body: { heightCm: 172 },
      garment: { garmentLengthCm: 66, garmentShoulderCm: 46, garmentChestCm: 106 },
    });
    expect(headShoulderOnly.mode).toBe("upper_body_head_shoulder");
    expect(headShoulderOnly.confidence).toBe("low");
    expect(
      headShoulderOnly.warnings.some((w) => w.startsWith("upper_body_head_shoulder_fallback:")),
    ).toBe(true);
  });

  it("极端透视畸变或尺寸矛盾时返回明确 warnings 并降级置信度", () => {
    const distorted = calibrateGarmentProportion({
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: {
        headTopY: 0.1,
        footBottomY: 0.9,
        shoulderLeftX: 0.15,
        shoulderRightX: 0.85,
      },
      body: {
        heightCm: 175,
        shoulderCm: 40,
        chestCm: 108,
      },
      garment: {
        garmentLengthCm: 120,
        garmentShoulderCm: 44,
        garmentChestCm: 100,
      },
    });

    expect(distorted.aspectScaleRatio).toBeGreaterThan(1.5);
    expect(distorted.confidence).toBe("low");
    expect(distorted.warnings.some((w) => w.startsWith("scale_distortion_detected:"))).toBe(true);
    expect(distorted.warnings.some((w) => w.startsWith("garment_chest_smaller_than_body:"))).toBe(
      true,
    );
  });

  it("锚点不足或坐标倒置时显式抛出异常", () => {
    expect(() =>
      calibrateGarmentProportion({
        photo: { imageWidth: 1080, imageHeight: 1920 },
        anchors: {},
        body: { heightCm: 170 },
        garment: { garmentLengthCm: 65, garmentShoulderCm: 44, garmentChestCm: 100 },
      }),
    ).toThrow(/proportion_anchors_insufficient/);

    expect(() =>
      calibrateGarmentProportion({
        photo: { imageWidth: 1080, imageHeight: 1920 },
        anchors: { headTopY: 0.8, footBottomY: 0.2 },
        body: { heightCm: 170 },
        garment: { garmentLengthCm: 65, garmentShoulderCm: 44, garmentChestCm: 100 },
      }),
    ).toThrow(/proportion_invalid_anchors/);
  });
});
