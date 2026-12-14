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

export type CameraDistancePreset = "close_mirror" | "standard" | "far_telephoto";
export type CameraDistanceSource = "user_manual" | "exif" | "user_preset" | "inferred";
export type CameraDistanceCategory = "close" | "medium" | "far";
export type CameraPitchAngle = "top_down" | "eye_level" | "low_angle";

/** 可选相机与拍摄几何元数据。 */
export interface CameraMetadataInput {
  /** 来自 EXIF 的等效 35mm 焦距（mm），如 24、26、50。 */
  readonly focalLength35mm?: number;
  /** 无 EXIF 时的三档拍摄距离预设（分别对应约 150cm / 250cm / 400cm）。 */
  readonly distancePreset?: CameraDistancePreset;
  /** 用户手填拍摄距离（cm）；若 isMirrorSelfie 为 true，表示人到镜面距离（光学光程自动 × 2）。 */
  readonly distanceCm?: number;
  /** 是否为对镜自拍。 */
  readonly isMirrorSelfie?: boolean;
}

export interface CameraPerspectiveInfo {
  readonly source: CameraDistanceSource;
  readonly focalLength35mm?: number;
  readonly estimatedDistanceCm?: number;
  readonly distanceCategory: CameraDistanceCategory;
  readonly pitchAngle: CameraPitchAngle;
  readonly pitchScaleRatio?: number;
  readonly frontPlaneMagnification: number;
  readonly torsoLocalScaleUsed: boolean;
  readonly promptCue: string;
}

/** 照片-身体-衣物比例校准输入。 */
export interface ProportionInput {
  readonly photo: PhotoMetadata;
  readonly anchors: BodyPhotoAnchors;
  readonly body: BodyMetricsInput;
  readonly garment: GarmentMetricsInput;
  readonly camera?: CameraMetadataInput;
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
  readonly cameraPerspective: CameraPerspectiveInfo;
  readonly warnings: readonly string[];
}

const HEAD_TO_SHOULDER_RATIO = 0.18;
const HPS_ABOVE_SHOULDER_RATIO = 0.025;
const SHOULDER_TO_WAIST_RATIO = 0.245;
const WAIST_TO_HIP_RATIO = 0.105;
const SHOULDER_TO_HIP_RATIO = SHOULDER_TO_WAIST_RATIO + WAIST_TO_HIP_RATIO;
const SHOULDER_WIDTH_TO_HEIGHT_RATIO = 0.235;
const CHEST_TO_SHOULDER_WIDTH_RATIO = 0.43;

const SCALE_RATIO_MIN = 0.75;
const SCALE_RATIO_MAX = 1.25;
const SEVERE_SCALE_RATIO_MIN = 0.6;
const SEVERE_SCALE_RATIO_MAX = 1.5;

const FULL_FRAME_DIAGONAL_MM = 43.27;
const PRESET_DISTANCE_CM: Readonly<Record<CameraDistancePreset, number>> = {
  close_mirror: 150,
  standard: 250,
  far_telephoto: 400,
};
const PITCH_TOP_DOWN_THRESHOLD = 1.08;
const PITCH_LOW_ANGLE_THRESHOLD = 0.92;
const PITCH_LOCAL_SCALE_MIN = 0.75;
const PITCH_LOCAL_SCALE_MAX = 1.35;
const DEFAULT_CHEST_PROTRUSION_CM = 11;
const MIN_CHEST_PROTRUSION_CM = 8;
const MAX_CHEST_PROTRUSION_CM = 16;
const MAX_PERSP_MAGNIFICATION = 1.18;
const PERSP_MIN_CLEARANCE_CM = 30;
const PERSP_WARNING_THRESHOLD = 1.06;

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
    return `下摆位于自然腰线上方约 ${absText}cm（短款露腰位置），明显高于自然垂落的前臂位置`;
  }
  if (hemOffsetFromWaistCm <= 2) {
    const direction = hemOffsetFromWaistCm >= 0 ? "下方" : "上方";
    return `下摆接近自然腰线（腰线${direction}约 ${absText}cm），处于自然垂落前臂中段水平，未遮盖裤腰`;
  }
  if (hemOffsetFromWaistCm < waistToHipCm * 0.55) {
    return `下摆落在裤腰下方约 ${absText}cm、及胯骨上缘，高于自然垂落的手腕骨`;
  }
  if (hemOffsetFromWaistCm < waistToHipCm * 0.9) {
    return `下摆应落在裤腰下方约 ${absText}cm、盖过门襟上半段与臀部上缘，与自然垂落的手腕大致齐平`;
  }
  if (hemOffsetFromWaistCm <= waistToHipCm * 1.25) {
    return `下摆落在腰线下方约 ${absText}cm、约齐臀线与虎口中段位置，与自然垂落的手掌根部齐平`;
  }
  if (hemOffsetFromWaistCm <= waistToHipCm * 1.85) {
    return `下摆位于腰线下方约 ${absText}cm，应完全覆盖臀部与裤裆至大腿最上段，接近自然垂落的手指指尖`;
  }
  return `下摆位于腰线下方约 ${absText}cm（中长款），明显超过自然垂落的手指指尖，落至大腿中部或以下`;
}

interface VerticalCalibration {
  readonly mode: ProportionCalibrationMode;
  readonly pxPerCmY: number;
  readonly pxPerCmYGlobal: number;
  readonly pxPerCmXOverride?: number;
  readonly pitchAngle: CameraPitchAngle;
  readonly pitchScaleRatio?: number;
  readonly torsoLocalScaleUsed: boolean;
  readonly referenceSpanDeltaY?: number;
  readonly referenceSpanHeightCm?: number;
  readonly confidence: ProportionConfidence;
  readonly confidenceScore: number;
}

function resolveShoulderToHipCm(body: BodyMetricsInput): number {
  const waistToHipCm = body.heightCm * WAIST_TO_HIP_RATIO;
  if (body.torsoLengthCm !== undefined) {
    return body.torsoLengthCm >= body.heightCm * 0.28
      ? body.torsoLengthCm
      : body.torsoLengthCm + waistToHipCm;
  }
  return body.heightCm * SHOULDER_TO_HIP_RATIO;
}

function classifyPitchAngle(pitchScaleRatio: number): CameraPitchAngle {
  if (pitchScaleRatio > PITCH_TOP_DOWN_THRESHOLD) {
    return "top_down";
  }
  if (pitchScaleRatio < PITCH_LOW_ANGLE_THRESHOLD) {
    return "low_angle";
  }
  return "eye_level";
}

function resolveVerticalCalibration(
  input: ProportionInput,
  anchors: BodyPhotoAnchors,
  warnings: string[],
): VerticalCalibration {
  const { imageWidth, imageHeight } = input.photo;
  const { body } = input;

  if (anchors.headTopY !== undefined && anchors.footBottomY !== undefined) {
    if (anchors.footBottomY <= anchors.headTopY) {
      throw new Error("proportion_invalid_anchors:footBottomY_must_be_greater_than_headTopY");
    }
    const fullDeltaY = anchors.footBottomY - anchors.headTopY;
    const bodyHeightPx = fullDeltaY * imageHeight;
    const pxPerCmYGlobal = bodyHeightPx / body.heightCm;
    let pxPerCmY = pxPerCmYGlobal;
    let pitchAngle: CameraPitchAngle = "eye_level";
    let pitchScaleRatio: number | undefined;
    let torsoLocalScaleUsed = false;

    if (anchors.shoulderY !== undefined && anchors.hipY !== undefined) {
      if (anchors.hipY <= anchors.shoulderY) {
        throw new Error("proportion_invalid_anchors:hipY_must_be_greater_than_shoulderY");
      }
      const torsoFraction = (anchors.hipY - anchors.shoulderY) / fullDeltaY;
      if (torsoFraction < 0.18 || torsoFraction > 0.55) {
        warnings.push(
          `torso_proportion_anomaly: 躯干在全身占比(${roundTo(torsoFraction, 3)})异常，可能存在俯仰透视畸变或标定偏差`,
        );
      }

      const shoulderToHipCm = resolveShoulderToHipCm(body);
      const torsoPx = (anchors.hipY - anchors.shoulderY) * imageHeight;
      const pxPerCmYTorso = torsoPx / shoulderToHipCm;
      pitchScaleRatio = pxPerCmYTorso / pxPerCmYGlobal;
      pitchAngle = classifyPitchAngle(pitchScaleRatio);

      if (pitchScaleRatio >= PITCH_LOCAL_SCALE_MIN && pitchScaleRatio <= PITCH_LOCAL_SCALE_MAX) {
        pxPerCmY = pxPerCmYTorso;
        torsoLocalScaleUsed = true;
      } else {
        warnings.push(
          `torso_pitch_scale_out_of_range: 躯干与全身局部比例比值(${roundTo(pitchScaleRatio, 3)})超出合理区间 [${PITCH_LOCAL_SCALE_MIN}, ${PITCH_LOCAL_SCALE_MAX}]，已安全回退全局比例尺`,
        );
      }
    }

    return {
      mode: "full_body",
      pxPerCmY,
      pxPerCmYGlobal,
      pitchAngle,
      pitchScaleRatio,
      torsoLocalScaleUsed,
      referenceSpanDeltaY: fullDeltaY,
      referenceSpanHeightCm: body.heightCm,
      confidence: "high",
      confidenceScore: 0.95,
    };
  }

  if (anchors.shoulderY !== undefined && anchors.hipY !== undefined) {
    if (anchors.hipY <= anchors.shoulderY) {
      throw new Error("proportion_invalid_anchors:hipY_must_be_greater_than_shoulderY");
    }
    const shoulderToHipCm = resolveShoulderToHipCm(body);
    const deltaY = anchors.hipY - anchors.shoulderY;
    const torsoPx = deltaY * imageHeight;
    const pxPerCmY = torsoPx / shoulderToHipCm;
    return {
      mode: "half_body_torso",
      pxPerCmY,
      pxPerCmYGlobal: pxPerCmY,
      pitchAngle: "eye_level",
      torsoLocalScaleUsed: true,
      referenceSpanDeltaY: deltaY,
      referenceSpanHeightCm: shoulderToHipCm,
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
      pxPerCmYGlobal: pxPerCm,
      pxPerCmXOverride: pxPerCm,
      pitchAngle: "eye_level",
      torsoLocalScaleUsed: false,
      confidence: "low",
      confidenceScore: body.shoulderCm !== undefined ? 0.48 : 0.35,
    };
  }

  if (anchors.headTopY !== undefined && anchors.shoulderY !== undefined) {
    if (anchors.shoulderY <= anchors.headTopY) {
      throw new Error("proportion_invalid_anchors:shoulderY_must_be_greater_than_headTopY");
    }
    const deltaY = anchors.shoulderY - anchors.headTopY;
    const refHeightCm = body.heightCm * HEAD_TO_SHOULDER_RATIO;
    const headShoulderPx = deltaY * imageHeight;
    const pxPerCmY = headShoulderPx / refHeightCm;
    warnings.push("upper_body_head_shoulder_fallback: 仅存在头顶与肩线锚点，已按头肩比例估算");
    return {
      mode: "upper_body_head_shoulder",
      pxPerCmY,
      pxPerCmYGlobal: pxPerCmY,
      pitchAngle: "eye_level",
      torsoLocalScaleUsed: false,
      referenceSpanDeltaY: deltaY,
      referenceSpanHeightCm: refHeightCm,
      confidence: "low",
      confidenceScore: 0.4,
    };
  }

  throw new Error(
    "proportion_anchors_insufficient: 需要 headTopY+footBottomY、shoulderY+hipY、shoulderLeftX+shoulderRightX 或 headTopY+shoulderY 之一",
  );
}

/**
 * 根据画幅宽高比推导 35mm 等效垂直传感器高度（mm）：
 * h_sensor_35 = 43.27 / sqrt(1 + r^2)，其中 r = imageWidth / imageHeight。
 */
export function computeEquivalentVerticalSensorMm(imageWidth: number, imageHeight: number): number {
  const aspectRatio = imageWidth / imageHeight;
  return FULL_FRAME_DIAGONAL_MM / Math.sqrt(1 + aspectRatio * aspectRatio);
}

function classifyDistanceCategory(distanceCm: number | undefined): CameraDistanceCategory {
  if (distanceCm === undefined) {
    return "medium";
  }
  if (distanceCm < 180) {
    return "close";
  }
  if (distanceCm <= 320) {
    return "medium";
  }
  return "far";
}

function buildCameraPromptCue(params: {
  readonly focalLength35mm?: number;
  readonly estimatedDistanceCm?: number;
  readonly distanceCategory: CameraDistanceCategory;
  readonly pitchAngle: CameraPitchAngle;
  readonly frontPlaneMagnification: number;
  readonly isMirrorSelfie?: boolean;
}): string {
  const parts: string[] = [];
  if (params.focalLength35mm !== undefined) {
    parts.push(`${roundTo(params.focalLength35mm, 1)}mm equivalent focal length`);
  }
  const distDesc =
    params.distanceCategory === "close"
      ? "close-range"
      : params.distanceCategory === "far"
        ? "far telephoto-range"
        : "medium-range";
  parts.push(
    params.estimatedDistanceCm !== undefined
      ? `${distDesc} (~${Math.round(params.estimatedDistanceCm)} cm optical distance${params.isMirrorSelfie ? ", mirror selfie" : ""})`
      : distDesc,
  );
  const pitchDesc =
    params.pitchAngle === "top_down"
      ? "slightly top-down camera pitch (preserve upper-torso prominence without shrinking garment length)"
      : params.pitchAngle === "low_angle"
        ? "low-angle upward camera pitch"
        : "eye-level camera pitch";
  parts.push(pitchDesc);
  if (params.frontPlaneMagnification > 1.02) {
    parts.push(
      `front-plane perspective magnification ${roundTo(params.frontPlaneMagnification, 3)}x`,
    );
  }
  return `${parts.join(", ")}. Match the exact lens perspective, foreshortening, and head-to-body ratio of Image 1; strictly FORBIDDEN to flatten perspective or elongate torso/legs.`;
}

function resolveCameraPerspective(
  input: ProportionInput,
  vertical: VerticalCalibration,
  warnings: string[],
): CameraPerspectiveInfo {
  const camera = input.camera;
  const { imageWidth, imageHeight } = input.photo;
  const focalLength35mm = camera?.focalLength35mm;

  let source: CameraDistanceSource = "inferred";
  let estimatedDistanceCm: number | undefined;

  if (camera?.distanceCm !== undefined) {
    source = "user_manual";
    estimatedDistanceCm = camera.isMirrorSelfie ? camera.distanceCm * 2 : camera.distanceCm;
  } else if (
    focalLength35mm !== undefined &&
    vertical.referenceSpanDeltaY !== undefined &&
    vertical.referenceSpanHeightCm !== undefined
  ) {
    source = "exif";
    const verticalSensorMm = computeEquivalentVerticalSensorMm(imageWidth, imageHeight);
    estimatedDistanceCm =
      (focalLength35mm / verticalSensorMm) *
      (vertical.referenceSpanHeightCm / vertical.referenceSpanDeltaY);
  } else if (camera?.distancePreset !== undefined) {
    source = "user_preset";
    estimatedDistanceCm = PRESET_DISTANCE_CM[camera.distancePreset];
  }

  const deltaZCm =
    input.body.chestCm !== undefined
      ? Math.min(
          MAX_CHEST_PROTRUSION_CM,
          Math.max(MIN_CHEST_PROTRUSION_CM, (input.body.chestCm / (2 * Math.PI)) * 0.72),
        )
      : DEFAULT_CHEST_PROTRUSION_CM;

  let frontPlaneMagnification = 1;
  if (
    estimatedDistanceCm !== undefined &&
    estimatedDistanceCm > deltaZCm + PERSP_MIN_CLEARANCE_CM
  ) {
    const rawMag = estimatedDistanceCm / (estimatedDistanceCm - deltaZCm);
    frontPlaneMagnification = Math.min(MAX_PERSP_MAGNIFICATION, Math.max(1, rawMag));
  }

  if (frontPlaneMagnification > PERSP_WARNING_THRESHOLD) {
    warnings.push(
      `close_range_perspective_compensated: 近距拍摄（约 ${Math.round(estimatedDistanceCm ?? 0)}cm）前片透视放大 ${roundTo((frontPlaneMagnification - 1) * 100, 1)}%，已自动补偿衣长与衣宽投影比例`,
    );
  }

  const distanceCategory = classifyDistanceCategory(estimatedDistanceCm);
  const roundedDistance =
    estimatedDistanceCm !== undefined ? roundTo(estimatedDistanceCm, 1) : undefined;
  const roundedMag = roundTo(frontPlaneMagnification, 4);

  return {
    source,
    ...(focalLength35mm !== undefined ? { focalLength35mm: roundTo(focalLength35mm, 1) } : {}),
    ...(roundedDistance !== undefined ? { estimatedDistanceCm: roundedDistance } : {}),
    distanceCategory,
    pitchAngle: vertical.pitchAngle,
    ...(vertical.pitchScaleRatio !== undefined
      ? { pitchScaleRatio: roundTo(vertical.pitchScaleRatio, 4) }
      : {}),
    frontPlaneMagnification: roundedMag,
    torsoLocalScaleUsed: vertical.torsoLocalScaleUsed,
    promptCue: buildCameraPromptCue({
      focalLength35mm,
      estimatedDistanceCm: roundedDistance,
      distanceCategory,
      pitchAngle: vertical.pitchAngle,
      frontPlaneMagnification: roundedMag,
      isMirrorSelfie: camera?.isMirrorSelfie,
    }),
  };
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
  assertOptionalPositiveFinite("camera.focalLength35mm", input.camera?.focalLength35mm);
  assertOptionalPositiveFinite("camera.distanceCm", input.camera?.distanceCm);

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
  const cameraPerspective = resolveCameraPerspective(input, vertical, warnings);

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

  const kPersp = cameraPerspective.frontPlaneMagnification;
  const overlayHeightRatio = ((garment.garmentLengthCm * pxPerCmY) / imageHeight) * kPersp;
  const effectiveGarmentWidthCm = Math.max(garment.garmentShoulderCm, garment.garmentChestCm / 2);
  const overlayWidthRatio = ((effectiveGarmentWidthCm * pxPerCmX) / imageWidth) * kPersp;
  const shoulderWidthRatio = (garment.garmentShoulderCm * pxPerCmX) / imageWidth;

  const centerX =
    anchors.shoulderLeftX !== undefined && anchors.shoulderRightX !== undefined
      ? (anchors.shoulderLeftX + anchors.shoulderRightX) / 2
      : 0.5;

  let outerShoulderY: number;
  if (anchors.shoulderY !== undefined) {
    outerShoulderY = anchors.shoulderY;
  } else if (anchors.headTopY !== undefined && anchors.footBottomY !== undefined) {
    outerShoulderY =
      anchors.headTopY + (anchors.footBottomY - anchors.headTopY) * HEAD_TO_SHOULDER_RATIO;
  } else {
    outerShoulderY = 0.2;
    warnings.push("missing_vertical_anchor_y: 缺少肩线纵坐标，已使用默认垂直锚点 0.2");
  }

  // 成衣衣长从侧颈点 HPS（High Point Shoulder，约高于外肩峰线身高 2.5%）起算
  const rawHpsOffsetCm = body.heightCm * HPS_ABOVE_SHOULDER_RATIO;
  const rawHpsOffsetNorm = (rawHpsOffsetCm * pxPerCmY) / imageHeight;
  const minHeadBoundY = anchors.headTopY ?? 0;
  const topY = Math.max(minHeadBoundY, outerShoulderY - rawHpsOffsetNorm);
  const actualHpsOffsetCm = ((outerShoulderY - topY) * imageHeight) / pxPerCmY;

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

  const estimatedWaistY = outerShoulderY + (shoulderToWaistCm * pxPerCmY) / imageHeight;
  const estimatedHipY = estimatedWaistY + (waistToHipCm * pxPerCmY) / imageHeight;
  const hpsToWaistCm = shoulderToWaistCm + actualHpsOffsetCm;
  const hemOffsetFromWaistCm = roundTo(garment.garmentLengthCm - hpsToWaistCm, 1);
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
    cameraPerspective,
    warnings,
  };
}
