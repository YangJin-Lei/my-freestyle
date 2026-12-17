import { describe, expect, it } from "vitest";
import { calibrateGarmentProportion, computeEquivalentVerticalSensorMm } from "../src/index";

describe("calibrateGarmentProportion", () => {
  it("uses a measured hip to classify 65 cm and 76 cm without moving their calibrated hem targets", () => {
    const input = {
      photo: { imageWidth: 1024, imageHeight: 1536 },
      anchors: {
        headTopY: 0.016,
        footBottomY: 0.957,
        shoulderY: 0.188,
        waistY: 0.45,
        hipY: 0.53,
        shoulderLeftX: 0.337,
        shoulderRightX: 0.664,
      },
      body: { heightCm: 177, shoulderCm: 44, chestCm: 96 },
      garment: { garmentLengthCm: 65, garmentShoulderCm: 44, garmentChestCm: 106 },
    };
    const a = calibrateGarmentProportion(input);
    const b = calibrateGarmentProportion({
      ...input,
      garment: { garmentLengthCm: 76, garmentShoulderCm: 47, garmentChestCm: 114 },
    });
    expect(a).toMatchObject({
      pxPerCmY: 8.4796,
      estimatedWaistY: 0.45,
      estimatedHipY: 0.53,
      anchor: { topY: 0.163571, bottomY: 0.522409 },
      hemOffsetFromHipCm: -1.4,
      hemZone: "regular",
    });
    expect(b).toMatchObject({
      estimatedHipY: 0.53,
      anchor: { topY: 0.163571, bottomY: 0.583136 },
      hemOffsetFromHipCm: 9.6,
      hemZone: "long_hip",
    });
    const fallback = calibrateGarmentProportion({ ...input, anchorSources: { hipY: "default" } });
    expect(fallback).toMatchObject({
      estimatedHipY: 0.5526,
      hemOffsetFromHipCm: -5.5,
      anchor: a.anchor,
    });
  });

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
    // HPS 比外肩峰高 170 * 0.025 = 4.25 cm；hpsToWaist = 42 + 4.25 = 46.25 cm；56 - 46.25 = 9.75 -> 9.8 cm
    expect(result.hemOffsetFromWaistCm).toBe(9.8);
    expect(result.hemZone).toBe("short");
    expect(result.hemPlacementDescription).toContain("腰线下方约 9.8cm");
    expect(result.hemPlacementDescription).toContain("臀线上方约 8cm");
    expect(result.hemPlacementDescription).toContain(
      "短款位置，盖过下装腰头、停在臀部上缘之上，露出胯部中下段与裆线",
    );
    expect(result.hemPlacementDescription).not.toContain("手腕");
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
    // HPS 上移 170 * 0.025 = 4.25cm => topY < 0.22
    const expectedHpsShift = (170 * 0.025 * (600 / 59.5)) / 1200;
    expect(result.anchor.topY).toBeCloseTo(0.22 - expectedHpsShift, 5);
    expect(result.anchor.centerX).toBeCloseTo(0.5, 5);
    expect(result.hemOffsetFromWaistCm).toBeGreaterThan(16);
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
    expect(shorter.hemZone).toBe("regular");
    expect(shorter.hemPlacementDescription).toContain(
      "常规款位置，落在臀部中段附近，盖过腰头与上胯、露出裆底及下方",
    );

    const cropTop = calibrateGarmentProportion({
      ...common,
      body: { heightCm: 175, torsoLengthCm: 43 },
      garment: { garmentLengthCm: 38, garmentShoulderCm: 40, garmentChestCm: 92 },
    });
    // HPS-to-waist = 43 + 175 * 0.025 = 47.375 cm; 38 - 47.375 = -9.4 cm
    expect(cropTop.hemOffsetFromWaistCm).toBe(-9.4);
    expect(cropTop.hemPlacementDescription).toContain("腰线上方约 9.4cm");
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

  it("9:16、3:2 竖屏与 16:9 横屏下，24mm / 50mm EXIF 焦距反推物理拍摄距离准确", () => {
    const cases = [
      { label: "9:16 @ 24mm", w: 1080, h: 1920, f: 24, deltaY: 0.8 },
      { label: "3:2 portrait @ 50mm", w: 1000, h: 1500, f: 50, deltaY: 0.8 },
      { label: "16:9 landscape @ 24mm", w: 1920, h: 1080, f: 24, deltaY: 0.7 },
    ] as const;

    for (const c of cases) {
      const r = c.w / c.h;
      const expectedSensorH = 43.27 / Math.sqrt(1 + r * r);
      expect(computeEquivalentVerticalSensorMm(c.w, c.h)).toBeCloseTo(expectedSensorH, 6);

      const expectedDistance = (c.f / expectedSensorH) * (170 / c.deltaY);
      const res = calibrateGarmentProportion({
        photo: { imageWidth: c.w, imageHeight: c.h },
        anchors: { headTopY: 0.1, footBottomY: 0.1 + c.deltaY },
        body: { heightCm: 170 },
        garment: { garmentLengthCm: 64, garmentShoulderCm: 44, garmentChestCm: 100 },
        camera: { focalLength35mm: c.f },
      });

      expect(res.cameraPerspective.source).toBe("exif");
      expect(res.cameraPerspective.focalLength35mm).toBe(c.f);
      expect(res.cameraPerspective.estimatedDistanceCm).toBeCloseTo(expectedDistance, 0);
    }

    // 3:2 竖屏传感高度应严格约为 36mm，16:9 横屏约为 21.21mm
    expect(computeEquivalentVerticalSensorMm(1000, 1500)).toBeCloseTo(36, 1);
    expect(computeEquivalentVerticalSensorMm(1920, 1080)).toBeCloseTo(21.21, 1);
  });

  it("近拍(120cm)与远拍(400cm)下景深前片放大补偿 k_persp 正确修正上衣投影宽高比", () => {
    const base = {
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: {
        headTopY: 0.08,
        footBottomY: 0.92,
        shoulderLeftX: 0.34,
        shoulderRightX: 0.66,
      },
      body: { heightCm: 170, shoulderCm: 40, chestCm: 96 },
      garment: { garmentLengthCm: 60, garmentShoulderCm: 44, garmentChestCm: 104 },
    };

    const close = calibrateGarmentProportion({
      ...base,
      camera: { distanceCm: 120 },
    });
    const far = calibrateGarmentProportion({
      ...base,
      camera: { distanceCm: 400 },
    });

    // deltaZ = clamp(96 / (2*PI) * 0.72, 8, 16) = 11.0007 cm
    // close k_persp = 120 / (120 - 11.0007) ≈ 1.1009 (> 1.06 触发友好补偿提示)
    expect(close.cameraPerspective.source).toBe("user_manual");
    expect(close.cameraPerspective.distanceCategory).toBe("close");
    expect(close.cameraPerspective.frontPlaneMagnification).toBeCloseTo(1.1009, 2);
    expect(close.warnings.some((w) => w.startsWith("close_range_perspective_compensated:"))).toBe(
      true,
    );

    expect(far.cameraPerspective.distanceCategory).toBe("far");
    expect(far.cameraPerspective.frontPlaneMagnification).toBeCloseTo(1.0283, 2);
    expect(far.warnings).toEqual([]);

    expect(close.overlayHeightRatio).toBeGreaterThan(far.overlayHeightRatio);
    expect(close.overlayWidthRatio).toBeGreaterThan(far.overlayWidthRatio);
    expect(close.overlayHeightRatio / far.overlayHeightRatio).toBeCloseTo(
      close.cameraPerspective.frontPlaneMagnification /
        far.cameraPerspective.frontPlaneMagnification,
      3,
    );
  });

  it("俯拍与仰拍下准确识别俯仰角并启用上半身局部比例尺，超限异常时安全回退全局比例尺", () => {
    const common = {
      photo: { imageWidth: 1080, imageHeight: 1920 },
      body: { heightCm: 170 },
      garment: { garmentLengthCm: 60, garmentShoulderCm: 44, garmentChestCm: 100 },
    };

    // 标准躯干占比 0.35；俯拍使躯干占比放大至 0.42 (0.8 * 0.525 -> pitchScaleRatio = 1.2)
    const topDown = calibrateGarmentProportion({
      ...common,
      anchors: {
        headTopY: 0.1,
        footBottomY: 0.9,
        shoulderY: 0.24,
        hipY: 0.66, // deltaY = 0.42 vs fullDeltaY = 0.8 => 0.42 / (0.8 * 0.35) = 1.5? 0.42/(0.8*0.35)=1.5; let's use 0.336 => 1.20!
      },
    });
    // Wait: check 0.24..0.66 => 0.42 / (0.8 * 0.35 = 0.28) = 1.5 (> 1.35 triggers fallback!). Let's test BOTH 1.20 (in-range) AND 1.50 (out-of-range)!
    expect(topDown.cameraPerspective.pitchAngle).toBe("top_down");
    expect(topDown.cameraPerspective.pitchScaleRatio).toBeCloseTo(1.5, 3);
    expect(topDown.cameraPerspective.torsoLocalScaleUsed).toBe(false);
    expect(topDown.warnings.some((w) => w.startsWith("torso_pitch_scale_out_of_range:"))).toBe(
      true,
    );

    // 合理物理区间内俯拍：pitchScaleRatio = 1.20 (shoulderY=0.24, hipY=0.576 => torsoDeltaY=0.336, 0.336/0.28=1.20)
    const realisticTopDown = calibrateGarmentProportion({
      ...common,
      anchors: {
        headTopY: 0.1,
        footBottomY: 0.9,
        shoulderY: 0.24,
        hipY: 0.576,
      },
    });
    expect(realisticTopDown.cameraPerspective.pitchAngle).toBe("top_down");
    expect(realisticTopDown.cameraPerspective.pitchScaleRatio).toBeCloseTo(1.2, 3);
    expect(realisticTopDown.cameraPerspective.torsoLocalScaleUsed).toBe(true);
    // 局部比例尺应为全局比例尺的 1.2 倍，避免衣长在俯拍时缩水
    const globalPxPerCm = (0.8 * 1920) / 170;
    expect(realisticTopDown.pxPerCmY).toBeCloseTo(globalPxPerCm * 1.2, 2);
    expect(realisticTopDown.cameraPerspective.promptCue).toContain("top-down");

    // 合理物理区间内仰拍：pitchScaleRatio = 0.82 (torsoDeltaY = 0.28 * 0.82 = 0.2296)
    const lowAngle = calibrateGarmentProportion({
      ...common,
      anchors: {
        headTopY: 0.1,
        footBottomY: 0.9,
        shoulderY: 0.24,
        hipY: 0.4696,
      },
    });
    expect(lowAngle.cameraPerspective.pitchAngle).toBe("low_angle");
    expect(lowAngle.cameraPerspective.pitchScaleRatio).toBeCloseTo(0.82, 3);
    expect(lowAngle.cameraPerspective.torsoLocalScaleUsed).toBe(true);
    expect(lowAngle.pxPerCmY).toBeCloseTo(globalPxPerCm * 0.82, 2);
    expect(lowAngle.cameraPerspective.promptCue).toContain("low-angle");
  });

  it("支持对镜自拍光程翻倍、三档距离预设与无 camera 时完全向后兼容", () => {
    const base = {
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: { headTopY: 0.1, footBottomY: 0.9 },
      body: { heightCm: 175 },
      garment: { garmentLengthCm: 68, garmentShoulderCm: 46, garmentChestCm: 108 },
    };

    const mirrorSelfie = calibrateGarmentProportion({
      ...base,
      camera: { distanceCm: 100, isMirrorSelfie: true },
    });
    expect(mirrorSelfie.cameraPerspective.source).toBe("user_manual");
    expect(mirrorSelfie.cameraPerspective.estimatedDistanceCm).toBe(200);
    expect(mirrorSelfie.cameraPerspective.distanceCategory).toBe("medium");
    expect(mirrorSelfie.cameraPerspective.promptCue).toContain("mirror selfie");

    const presetClose = calibrateGarmentProportion({
      ...base,
      camera: { distancePreset: "close_mirror" },
    });
    const presetStd = calibrateGarmentProportion({
      ...base,
      camera: { distancePreset: "standard" },
    });
    const presetFar = calibrateGarmentProportion({
      ...base,
      camera: { distancePreset: "far_telephoto" },
    });
    expect(presetClose.cameraPerspective.source).toBe("user_preset");
    expect(presetClose.cameraPerspective.estimatedDistanceCm).toBe(150);
    expect(presetStd.cameraPerspective.estimatedDistanceCm).toBe(250);
    expect(presetFar.cameraPerspective.estimatedDistanceCm).toBe(400);

    const noCamera = calibrateGarmentProportion(base);
    expect(noCamera.cameraPerspective.source).toBe("inferred");
    expect(noCamera.cameraPerspective.estimatedDistanceCm).toBeUndefined();
    expect(noCamera.cameraPerspective.frontPlaneMagnification).toBe(1);
    expect(noCamera.warnings).toEqual([]);
  });

  it("175cm 基准下以侧颈点 HPS 起算 50/65/68/76/105cm 完整覆盖 5 档中性下装地标，无特例过拟合", () => {
    const common = {
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: { headTopY: 0.08, footBottomY: 0.92 },
      body: { heightCm: 175 },
    };

    const g50 = calibrateGarmentProportion({
      ...common,
      garment: { garmentLengthCm: 50, garmentShoulderCm: 44, garmentChestCm: 98 },
    });
    expect(g50.hemZone).toBe("cropped");
    expect(g50.hemPlacementDescription).toContain("齐腰/露腰超短款");
    expect(g50.hemPlacementDescription).toContain("完整露出下装腰头与胯部");

    const g65 = calibrateGarmentProportion({
      ...common,
      garment: { garmentLengthCm: 65, garmentShoulderCm: 46, garmentChestCm: 106 },
    });
    expect(g65.hemZone).toBe("regular");
    expect(g65.hemOffsetFromWaistCm).toBe(17.8);
    expect(g65.hemPlacementDescription).toContain("腰线下方约 17.8cm");
    expect(g65.hemPlacementDescription).toContain("臀线上方约 0.6cm");
    expect(g65.hemPlacementDescription).toContain("常规款位置");

    const g68 = calibrateGarmentProportion({
      ...common,
      garment: { garmentLengthCm: 68, garmentShoulderCm: 46, garmentChestCm: 108 },
    });
    expect(g68.hemZone).toBe("regular");

    const g76 = calibrateGarmentProportion({
      ...common,
      garment: { garmentLengthCm: 76, garmentShoulderCm: 48, garmentChestCm: 114 },
    });
    expect(g76.hemZone).toBe("long_hip");
    expect(g76.hemOffsetFromWaistCm).toBe(28.8);
    expect(g76.hemPlacementDescription).toContain("腰线下方约 28.8cm");
    expect(g76.hemPlacementDescription).toContain("臀线下方约 10.4cm");
    expect(g76.hemPlacementDescription).toContain("完全遮盖整个胯部与裆线，下摆垂落至大腿最上段");

    const g105 = calibrateGarmentProportion({
      ...common,
      garment: { garmentLengthCm: 105, garmentShoulderCm: 48, garmentChestCm: 116 },
    });
    expect(g105.hemZone).toBe("coat");
    expect(g105.hemPlacementDescription).toContain("长风衣/大衣款");
    expect(g105.hemPlacementDescription).toContain("严禁被截短到大腿最上段");

    for (const desc of [
      g50.hemPlacementDescription,
      g65.hemPlacementDescription,
      g76.hemPlacementDescription,
      g105.hemPlacementDescription,
    ]) {
      expect(desc).not.toMatch(/手腕|虎口|掌根|指尖/);
      expect(desc).not.toContain("拉链");
    }
  });

  it("4 组典型身材与衣长（160/175/185）均输出准确 hemZone 与中性下装地标", () => {
    const cases = [
      { heightCm: 160, garmentLengthCm: 58, zone: "regular", keyword: "常规款位置" },
      { heightCm: 160, garmentLengthCm: 70, zone: "long_hip", keyword: "盖臀长款" },
      { heightCm: 175, garmentLengthCm: 65, zone: "regular", keyword: "常规款位置" },
      { heightCm: 175, garmentLengthCm: 76, zone: "long_hip", keyword: "盖臀长款" },
      { heightCm: 185, garmentLengthCm: 70, zone: "regular", keyword: "常规款位置" },
      { heightCm: 185, garmentLengthCm: 80, zone: "long_hip", keyword: "盖臀长款" },
      { heightCm: 175, garmentLengthCm: 58, zone: "short", keyword: "短款位置" },
      { heightCm: 175, garmentLengthCm: 70, zone: "long_hip", keyword: "盖臀中长款" },
    ] as const;

    for (const c of cases) {
      const res = calibrateGarmentProportion({
        photo: { imageWidth: 900, imageHeight: 1200 },
        anchors: {
          headTopY: 0.05,
          footBottomY: 0.95,
          shoulderY: 0.212,
          hipY: 0.527,
          shoulderLeftX: 0.35,
          shoulderRightX: 0.65,
        },
        body: { heightCm: c.heightCm },
        garment: {
          garmentLengthCm: c.garmentLengthCm,
          garmentShoulderCm: 46,
          garmentChestCm: 106,
        },
      });
      expect(res.hemZone).toBe(c.zone);
      expect(res.hemPlacementDescription).toContain("腰线");
      expect(res.hemPlacementDescription).toContain("臀线");
      expect(res.hemPlacementDescription).toContain(c.keyword);
      expect(res.hemPlacementDescription).not.toMatch(/手腕|虎口|掌根|指尖/);
    }
  });

  it("pitchScaleRatio 在 1.349 到 1.351 之间连续融合无百像素跳变", () => {
    // 175cm 成人：标准 torsoRatio = 0.245 + 0.105 = 0.350, humanHeightRatio = 0.90 -> 0.315
    // 当 hipY - shoulderY = pitchScaleRatio * 0.315 时，torsoLocalScaleUsed 接近 1.35 边界
    const makeResult = (pitchRatio: number) =>
      calibrateGarmentProportion({
        photo: { imageWidth: 900, imageHeight: 1200 },
        anchors: {
          headTopY: 0.05,
          footBottomY: 0.95,
          shoulderY: 0.2,
          hipY: 0.2 + 0.315 * pitchRatio,
          shoulderLeftX: 0.35,
          shoulderRightX: 0.65,
        },
        body: { heightCm: 175 },
        garment: { garmentLengthCm: 65, garmentShoulderCm: 46, garmentChestCm: 106 },
      });

    const a = makeResult(1.349);
    const b = makeResult(1.351);
    const diffPx = Math.abs(a.anchor.bottomY - b.anchor.bottomY) * 1200;
    expect(diffPx).toBeLessThan(10);
  });

  it("近距离 40cm 到 42cm 透视放大曲线单调连续且无 72px 阶跃跳变", () => {
    const makeNearResult = (distanceCm: number) =>
      calibrateGarmentProportion({
        photo: { imageWidth: 1080, imageHeight: 1920 },
        anchors: { headTopY: 0.08, footBottomY: 0.92 },
        body: { heightCm: 175, chestCm: 96 },
        garment: { garmentLengthCm: 65, garmentShoulderCm: 46, garmentChestCm: 106 },
        camera: { distanceCm },
      });

    const d40 = makeNearResult(40);
    const d42 = makeNearResult(42);
    const diffPx = Math.abs(d40.anchor.bottomY - d42.anchor.bottomY) * 1920;
    expect(diffPx).toBeLessThan(5);
    expect(d40.cameraPerspective.frontPlaneMagnification).toBeGreaterThanOrEqual(
      d42.cameraPerspective.frontPlaneMagnification,
    );
  });

  it("半身照缺脚时走半身路径并标记 uncalibrated_default_anchors，不伪装高置信度", () => {
    const halfBody = calibrateGarmentProportion({
      photo: { imageWidth: 900, imageHeight: 1200 },
      photoMode: "half_body",
      anchors: {
        headTopY: 0.08,
        shoulderY: 0.26,
        hipY: 0.72,
      },
      anchorSources: {
        headTopY: "measured",
        shoulderY: "measured",
        hipY: "measured",
        footBottomY: "default",
      },
      body: { heightCm: 175 },
      garment: { garmentLengthCm: 65, garmentShoulderCm: 46, garmentChestCm: 106 },
    });

    expect(halfBody.confidence).not.toBe("high");
    expect(halfBody.warnings.some((item) => item.startsWith("uncalibrated_default_anchors:"))).toBe(
      true,
    );
  });

  it("支持 shoulderToWaistCm / shoulderToHipCm 拆分与镜面单程/实际光学距离语义", () => {
    const mirror = calibrateGarmentProportion({
      photo: { imageWidth: 900, imageHeight: 1200 },
      anchors: { headTopY: 0.05, footBottomY: 0.95 },
      body: {
        heightCm: 175,
        shoulderToWaistCm: 44,
        shoulderToHipCm: 63,
      },
      garment: { garmentLengthCm: 65, garmentShoulderCm: 46, garmentChestCm: 106 },
      camera: {
        distanceCm: 120,
        isMirrorSelfie: true,
        distanceSemantics: "subject_to_mirror",
      },
    });

    expect(mirror.cameraPerspective.distanceInputCm).toBe(120);
    expect(mirror.cameraPerspective.distanceSemantics).toBe("subject_to_mirror");
    expect(mirror.cameraPerspective.estimatedDistanceCm).toBe(240);
  });
});
