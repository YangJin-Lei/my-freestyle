import { clamp01 } from "./index";

/** 照片像素尺寸元数据（支持 9:16、3:4 等任意画幅）。 */
export interface PhotoMetadata {
  readonly imageWidth: number;
  readonly imageHeight: number;
}

/** 人体照片采样锚点（归一化 0~1 坐标，原点在左上角，Y 向下递增）。 */
export interface BodyPhotoAnchors {
  readonly headTopY?: number;
  readonly footBottomY?: number;
  readonly shoulderY?: number;
  readonly hipY?: number;
  readonly waistY?: number;
  readonly shoulderLeftX?: number;
  readonly shoulderRightX?: number;
}

/** 用户真实身体尺寸（cm）。 */
export interface BodyMetricsInput {
  readonly heightCm: number;
  readonly shoulderCm?: number;
  readonly chestCm?: number;
  readonly waistCm?: number;
  /** 肩颈点至自然腰线的上身躯干长度（cm）。 */
  readonly torsoLengthCm?: number;
}

/** 目标上衣实测尺寸（cm）。 */
export interface GarmentMetricsInput {
  readonly garmentLengthCm: number;
  readonly garmentShoulderCm: number;
  readonly garmentChestCm: number;
  readonly sleeveLengthCm?: number;
}

/** 照片-身体-衣物比例校准输入。 */
export interface ProportionInput {
  readonly photo: PhotoMetadata;
  readonly anchors: BodyPhotoAnchors;
  readonly body: BodyMetricsInput;
  readonly garment: GarmentMetricsInput;
}

export type ProportionCalibrationMode =
  | "full_body"
  | "half_body_torso"
  | "half_body_shoulder"
  | "upper_body_head_shoulder";

export type ProportionConfidence = "high" | "medium" | "low";

export interface ProportionAnchorBox {
  readonly centerX: number;
  readonly topY: number;
  readonly bottomY: number;
  readonly leftX: number;
  readonly rightX: number;
}

export interface ProportionResult {
  readonly mode: ProportionCalibrationMode;
  readonly confidence: ProportionConfidence;
  readonly confidenceScore: number;
  readonly pxPerCmY: number;
  readonly pxPerCmX: number;
  readonly aspectScaleRatio: number;
  readonly overlayHeightRatio: number;
  readonly overlayWidthRatio: number;
  readonly shoulderWidthRatio: number;
  readonly anchor: ProportionAnchorBox;
  readonly hemOffsetFromWaistCm: number;
  readonly hemOffsetFromHipCm: number;
  readonly hemPlacementDescription: string;
  readonly estimatedWaistY: number;
  readonly estimatedHipY: number;
  readonly warnings: readonly string[];
}

const HEAD_TO_SHOULDER_RATIO = 0.18;
const SHOULDER_TO_WAIST_RATIO = 0.245;
const WAIST_TO_HIP_RATIO = 0.105;
const SHOULDER_TO_HIP_RATIO = SHOULDER_TO_WAIST_RATIO + WAIST_TO_HIP_RATIO;
const SHOULDER_WIDTH_TO_HEIGHT_RATIO = 0.235;
const CHEST_TO_SHOULDER_WIDTH_RATIO = 0.43;

const SCALE_RATIO_MIN = 0.75;
const SCALE_RATIO_MAX = 1.25;
const SEVERE_SCALE_RATIO_MIN = 0.6;
const SEVERE_SCALE_RATIO_MAX = 1.5;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function assertPositiveFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`proportion_invalid_dimension:${name}`);
  }
}

function assertOptionalPositiveFinite(name: string, value: number | undefined): void {
  if (value !== undefined) {
    assertPositiveFinite(name, value);
  }
}

function sanitizeNormalized(
  name: string,
  value: number | undefined,
  warnings: string[],
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isFinite(value)) {
    throw new Error(`proportion_invalid_anchor:${name}`);
  }
  if (value < 0 || value > 1) {
    if (!warnings.some((item) => item.startsWith("anchor_out_of_frame:"))) {
      warnings.push(`anchor_out_of_frame: 锚点 ${name}=${value} 超出 [0,1] 范围，已截断至画面边界`);
    }
    return clamp01(value);
  }
  return value;
}

function formatCm(value: number): string {
  const rounded = roundTo(Math.abs(value), 1);
  return Number.isInteger(rounded) ? `${rounded}` : `${rounded}`;
}

function describeHemPlacement(hemOffsetFromWaistCm: number, waistToHipCm: number): string {
  const absText = formatCm(hemOffsetFromWaistCm);
  if (hemOffsetFromWaistCm < -2) {
    return `衣摆位于腰线上方约 ${absText}cm（短款露腰位置）`;
  }
  if (hemOffsetFromWaistCm <= 2) {
    const direction = hemOffsetFromWaistCm >= 0 ? "下方" : "上方";
    return `衣摆接近自然腰线（腰线${direction}约 ${absText}cm）`;
  }
  if (hemOffsetFromWaistCm < waistToHipCm * 0.55) {
    return `衣摆位于腰线下方约 ${absText}cm，及胯骨上缘`;
  }
  if (hemOffsetFromWaistCm < waistToHipCm * 0.9) {
    return `衣摆位于腰线下方约 ${absText}cm，覆盖臀部上缘`;
  }
  if (hemOffsetFromWaistCm <= waistToHipCm * 1.25) {
    return `衣摆位于腰线下方约 ${absText}cm，约齐臀线位置`;
  }
  if (hemOffsetFromWaistCm <= waistToHipCm * 1.85) {
    return `衣摆位于腰线下方约 ${absText}cm，完全覆盖臀部至大腿上段`;
  }
  return `衣摆位于腰线下方约 ${absText}cm，中长款及大腿中部或以下`;
}

interface VerticalCalibration {
  readonly mode: ProportionCalibrationMode;
  readonly pxPerCmY: number;
  readonly pxPerCmXOverride?: number;
  readonly confidence: ProportionConfidence;
  readonly confidenceScore: number;
}

function resolveVerticalCalibration(
  input: ProportionInput,
  anchors: BodyPhotoAnchors,
  warnings: string[],
): VerticalCalibration {
  const { imageWidth, imageHeight } = input.photo;
  const { body } = input;
  const waistToHipCm = body.heightCm * WAIST_TO_HIP_RATIO;

  if (anchors.headTopY !== undefined && anchors.footBottomY !== undefined) {
    if (anchors.footBottomY <= anchors.headTopY) {
      throw new Error("proportion_invalid_anchors:footBottomY_must_be_greater_than_headTopY");
    }
    const bodyHeightPx = (anchors.footBottomY - anchors.headTopY) * imageHeight;
    const pxPerCmY = bodyHeightPx / body.heightCm;
    if (anchors.shoulderY !== undefined && anchors.hipY !== undefined) {
      if (anchors.hipY <= anchors.shoulderY) {
        throw new Error("proportion_invalid_anchors:hipY_must_be_greater_than_shoulderY");
      }
      const torsoFraction =
        (anchors.hipY - anchors.shoulderY) / (anchors.footBottomY - anchors.headTopY);
      if (torsoFraction < 0.18 || torsoFraction > 0.55) {
        warnings.push(
          `torso_proportion_anomaly: 躯干在全身占比(${roundTo(torsoFraction, 3)})异常，可能存在俯仰透视畸变或标定偏差`,
        );
      }
    }
    return {
      mode: "full_body",
      pxPerCmY,
      confidence: "high",
      confidenceScore: 0.95,
    };
  }

  if (anchors.shoulderY !== undefined && anchors.hipY !== undefined) {
    if (anchors.hipY <= anchors.shoulderY) {
      throw new Error("proportion_invalid_anchors:hipY_must_be_greater_than_shoulderY");
    }
    const shoulderToHipCm =
      body.torsoLengthCm !== undefined
        ? body.torsoLengthCm >= body.heightCm * 0.28
          ? body.torsoLengthCm
          : body.torsoLengthCm + waistToHipCm
        : body.heightCm * SHOULDER_TO_HIP_RATIO;
    const torsoPx = (anchors.hipY - anchors.shoulderY) * imageHeight;
    return {
      mode: "half_body_torso",
      pxPerCmY: torsoPx / shoulderToHipCm,
      confidence: "medium",
      confidenceScore: body.torsoLengthCm !== undefined ? 0.72 : 0.62,
    };
  }

  if (anchors.shoulderLeftX !== undefined && anchors.shoulderRightX !== undefined) {
    if (anchors.shoulderRightX <= anchors.shoulderLeftX) {
      throw new Error(
        "proportion_invalid_anchors:shoulderRightX_must_be_greater_than_shoulderLeftX",
      );
    }
    const refShoulderCm =
      body.shoulderCm ??
      (body.chestCm !== undefined
        ? body.chestCm * CHEST_TO_SHOULDER_WIDTH_RATIO
        : body.heightCm * SHOULDER_WIDTH_TO_HEIGHT_RATIO);
    if (body.shoulderCm === undefined) {
      warnings.push(
        "missing_shoulder_width_fallback: 缺少全身及躯干纵向锚点且未提供肩宽，已按身高/胸围估算肩宽",
      );
    }
    const shoulderPx = (anchors.shoulderRightX - anchors.shoulderLeftX) * imageWidth;
    const pxPerCm = shoulderPx / refShoulderCm;
    return {
      mode: "half_body_shoulder",
      pxPerCmY: pxPerCm,
      pxPerCmXOverride: pxPerCm,
      confidence: "low",
      confidenceScore: body.shoulderCm !== undefined ? 0.48 : 0.35,
    };
  }

  if (anchors.headTopY !== undefined && anchors.shoulderY !== undefined) {
    if (anchors.shoulderY <= anchors.headTopY) {
      throw new Error("proportion_invalid_anchors:shoulderY_must_be_greater_than_headTopY");
    }
    const headShoulderPx = (anchors.shoulderY - anchors.headTopY) * imageHeight;
    const pxPerCmY = headShoulderPx / (body.heightCm * HEAD_TO_SHOULDER_RATIO);
    warnings.push("upper_body_head_shoulder_fallback: 仅存在头顶与肩线锚点，已按头肩比例估算");
    return {
      mode: "upper_body_head_shoulder",
      pxPerCmY,
      confidence: "low",
      confidenceScore: 0.4,
    };
  }

  throw new Error(
    "proportion_anchors_insufficient: 需要 headTopY+footBottomY、shoulderY+hipY、shoulderLeftX+shoulderRightX 或 headTopY+shoulderY 之一",
  );
}

/**
 * 纯函数：根据照片画幅、人体锚点、真实身体数据与衣物实测尺寸计算物理一致的缩放与衣摆落点。
 */
export function calibrateGarmentProportion(input: ProportionInput): ProportionResult {
  assertPositiveFinite("imageWidth", input.photo.imageWidth);
  assertPositiveFinite("imageHeight", input.photo.imageHeight);
  assertPositiveFinite("heightCm", input.body.heightCm);
  assertOptionalPositiveFinite("shoulderCm", input.body.shoulderCm);
  assertOptionalPositiveFinite("chestCm", input.body.chestCm);
  assertOptionalPositiveFinite("waistCm", input.body.waistCm);
  assertOptionalPositiveFinite("torsoLengthCm", input.body.torsoLengthCm);
  assertPositiveFinite("garmentLengthCm", input.garment.garmentLengthCm);
  assertPositiveFinite("garmentShoulderCm", input.garment.garmentShoulderCm);
  assertPositiveFinite("garmentChestCm", input.garment.garmentChestCm);
  assertOptionalPositiveFinite("sleeveLengthCm", input.garment.sleeveLengthCm);

  const warnings: string[] = [];
  const anchors: BodyPhotoAnchors = {
    headTopY: sanitizeNormalized("headTopY", input.anchors.headTopY, warnings),
    footBottomY: sanitizeNormalized("footBottomY", input.anchors.footBottomY, warnings),
    shoulderY: sanitizeNormalized("shoulderY", input.anchors.shoulderY, warnings),
    hipY: sanitizeNormalized("hipY", input.anchors.hipY, warnings),
    waistY: sanitizeNormalized("waistY", input.anchors.waistY, warnings),
    shoulderLeftX: sanitizeNormalized("shoulderLeftX", input.anchors.shoulderLeftX, warnings),
    shoulderRightX: sanitizeNormalized("shoulderRightX", input.anchors.shoulderRightX, warnings),
  };

  if (
    anchors.shoulderY !== undefined &&
    anchors.waistY !== undefined &&
    anchors.waistY <= anchors.shoulderY
  ) {
    throw new Error("proportion_invalid_anchors:waistY_must_be_greater_than_shoulderY");
  }

  const vertical = resolveVerticalCalibration(input, anchors, warnings);
  const { pxPerCmY, mode } = vertical;
  let { confidence, confidenceScore } = vertical;

  const { imageWidth, imageHeight } = input.photo;
  const { body, garment } = input;

  let pxPerCmX = vertical.pxPerCmXOverride ?? pxPerCmY;
  let aspectScaleRatio = 1;

  if (
    vertical.pxPerCmXOverride === undefined &&
    anchors.shoulderLeftX !== undefined &&
    anchors.shoulderRightX !== undefined
  ) {
    if (anchors.shoulderRightX <= anchors.shoulderLeftX) {
      throw new Error(
        "proportion_invalid_anchors:shoulderRightX_must_be_greater_than_shoulderLeftX",
      );
    }
    const bodyShoulderCm =
      body.shoulderCm ??
      (body.chestCm !== undefined
        ? body.chestCm * CHEST_TO_SHOULDER_WIDTH_RATIO
        : body.heightCm * SHOULDER_WIDTH_TO_HEIGHT_RATIO);
    const shoulderPxX = (anchors.shoulderRightX - anchors.shoulderLeftX) * imageWidth;
    pxPerCmX = shoulderPxX / bodyShoulderCm;
    aspectScaleRatio = pxPerCmX / pxPerCmY;

    if (aspectScaleRatio < SCALE_RATIO_MIN || aspectScaleRatio > SCALE_RATIO_MAX) {
      warnings.push(
        `scale_distortion_detected: 水平比例尺(${roundTo(pxPerCmX, 2)} px/cm)与垂直比例尺(${roundTo(pxPerCmY, 2)} px/cm)偏差过大（比值 ${roundTo(aspectScaleRatio, 2)}），可能存在透视畸变、侧身角度或输入数据矛盾`,
      );
      if (aspectScaleRatio < SEVERE_SCALE_RATIO_MIN || aspectScaleRatio > SEVERE_SCALE_RATIO_MAX) {
        confidence = "low";
        confidenceScore = Math.min(confidenceScore, 0.35);
      } else if (confidence === "high") {
        confidence = "medium";
        confidenceScore = Math.min(confidenceScore, 0.68);
      }
    }
  }

  const overlayHeightRatio = (garment.garmentLengthCm * pxPerCmY) / imageHeight;
  const effectiveGarmentWidthCm = Math.max(garment.garmentShoulderCm, garment.garmentChestCm / 2);
  const overlayWidthRatio = (effectiveGarmentWidthCm * pxPerCmX) / imageWidth;
  const shoulderWidthRatio = (garment.garmentShoulderCm * pxPerCmX) / imageWidth;

  const centerX =
    anchors.shoulderLeftX !== undefined && anchors.shoulderRightX !== undefined
      ? (anchors.shoulderLeftX + anchors.shoulderRightX) / 2
      : 0.5;

  let topY: number;
  if (anchors.shoulderY !== undefined) {
    topY = anchors.shoulderY;
  } else if (anchors.headTopY !== undefined && anchors.footBottomY !== undefined) {
    topY = anchors.headTopY + (anchors.footBottomY - anchors.headTopY) * HEAD_TO_SHOULDER_RATIO;
  } else {
    topY = 0.2;
    warnings.push("missing_vertical_anchor_y: 缺少肩线纵坐标，已使用默认垂直锚点 0.2");
  }

  const bottomY = topY + overlayHeightRatio;
  const leftX = centerX - overlayWidthRatio / 2;
  const rightX = centerX + overlayWidthRatio / 2;

  if (bottomY > 1) {
    warnings.push("garment_hem_out_of_frame: 预测衣摆超出照片下边缘");
  }
  if (leftX < 0 || rightX > 1) {
    warnings.push("garment_width_out_of_frame: 预测衣宽超出照片左右边缘");
  }

  const waistToHipCm = body.heightCm * WAIST_TO_HIP_RATIO;
  let shoulderToWaistCm: number;
  if (body.torsoLengthCm !== undefined) {
    shoulderToWaistCm =
      body.torsoLengthCm >= body.heightCm * 0.28
        ? body.torsoLengthCm - waistToHipCm
        : body.torsoLengthCm;
  } else if (anchors.waistY !== undefined && anchors.shoulderY !== undefined) {
    shoulderToWaistCm = ((anchors.waistY - anchors.shoulderY) * imageHeight) / pxPerCmY;
  } else {
    shoulderToWaistCm = body.heightCm * SHOULDER_TO_WAIST_RATIO;
  }

  const estimatedWaistY = topY + (shoulderToWaistCm * pxPerCmY) / imageHeight;
  const estimatedHipY = estimatedWaistY + (waistToHipCm * pxPerCmY) / imageHeight;
  const hemOffsetFromWaistCm = roundTo(garment.garmentLengthCm - shoulderToWaistCm, 1);
  const hemOffsetFromHipCm = roundTo(hemOffsetFromWaistCm - waistToHipCm, 1);
  const hemPlacementDescription = describeHemPlacement(hemOffsetFromWaistCm, waistToHipCm);

  if (body.chestCm !== undefined && garment.garmentChestCm < body.chestCm) {
    warnings.push(
      `garment_chest_smaller_than_body: 衣服胸围(${garment.garmentChestCm}cm)小于人体实测胸围(${body.chestCm}cm)，实际穿着可能偏紧`,
    );
  }
  if (body.shoulderCm !== undefined && garment.garmentShoulderCm < body.shoulderCm - 4) {
    warnings.push(
      `garment_shoulder_narrower_than_body: 衣服肩宽(${garment.garmentShoulderCm}cm)明显窄于人体肩宽(${body.shoulderCm}cm)`,
    );
  }
  if (garment.garmentLengthCm > body.heightCm * 0.8) {
    warnings.push(
      `garment_length_extreme: 上衣长度(${garment.garmentLengthCm}cm)接近或超过身高 80%，请核对实测尺码`,
    );
  }
  if (garment.sleeveLengthCm !== undefined && garment.sleeveLengthCm > body.heightCm * 0.55) {
    warnings.push(
      `garment_sleeve_length_extreme: 袖长(${garment.sleeveLengthCm}cm)异常偏长，请核对实测尺码`,
    );
  }

  return {
    mode,
    confidence,
    confidenceScore: roundTo(confidenceScore, 2),
    pxPerCmY: roundTo(pxPerCmY, 4),
    pxPerCmX: roundTo(pxPerCmX, 4),
    aspectScaleRatio: roundTo(aspectScaleRatio, 4),
    overlayHeightRatio: roundTo(overlayHeightRatio, 6),
    overlayWidthRatio: roundTo(overlayWidthRatio, 6),
    shoulderWidthRatio: roundTo(shoulderWidthRatio, 6),
    anchor: {
      centerX: roundTo(centerX, 6),
      topY: roundTo(topY, 6),
      bottomY: roundTo(bottomY, 6),
      leftX: roundTo(leftX, 6),
      rightX: roundTo(rightX, 6),
    },
    hemOffsetFromWaistCm,
    hemOffsetFromHipCm,
    hemPlacementDescription,
    estimatedWaistY: roundTo(estimatedWaistY, 6),
    estimatedHipY: roundTo(estimatedHipY, 6),
    warnings,
  };
}
