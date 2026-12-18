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

export type AnchorSource = "measured" | "default";

export interface AnchorSourceMap {
  readonly headTopY?: AnchorSource;
  readonly footBottomY?: AnchorSource;
  readonly shoulderY?: AnchorSource;
  readonly hipY?: AnchorSource;
  readonly waistY?: AnchorSource;
  readonly shoulderLeftX?: AnchorSource;
  readonly shoulderRightX?: AnchorSource;
}

/** 用户真实身体尺寸（cm）。 */
export interface BodyMetricsInput {
  readonly heightCm: number;
  readonly shoulderCm?: number;
  readonly chestCm?: number;
  readonly waistCm?: number;
  /** 肩峰至自然腰线的上身躯干长度（cm）。 */
  readonly shoulderToWaistCm?: number;
  /** 肩峰至臀线的躯干长度（cm）。 */
  readonly shoulderToHipCm?: number;
  /** 兼容旧字段：肩颈点至自然腰线的上身躯干长度（cm）。 */
  readonly torsoLengthCm?: number;
}

/** 目标上衣实测尺寸（cm）。 */
export interface GarmentMetricsInput {
  readonly category?: string;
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
  /** 无 EXIF 时的三档拍摄距离预设（分别对应约 150cm / 250cm / 400cm 实际光学距离）。 */
  readonly distancePreset?: CameraDistancePreset;
  /** 用户手填拍摄距离（cm）；若 isMirrorSelfie 为 true，表示人到镜面单程距离（实际光学光程自动 × 2）。 */
  readonly distanceCm?: number;
  /** 显式说明 distanceCm 语义（单程镜面距离 vs 直接光学距离）。 */
  readonly distanceSemantics?: "optical_path" | "subject_to_mirror";
  /** 是否为对镜自拍。 */
  readonly isMirrorSelfie?: boolean;
}

export interface CameraPerspectiveInfo {
  readonly source: CameraDistanceSource;
  readonly focalLength35mm?: number;
  readonly distanceInputCm?: number;
  readonly estimatedDistanceCm?: number;
  readonly distanceSemantics?:
    | "optical_path"
    | "subject_to_mirror"
    | "exif_pinhole_proxy"
    | "preset_optical";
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
  readonly photoMode?: "full_body" | "half_body";
  readonly anchorSources?: AnchorSourceMap;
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

export type HemZone = "cropped" | "short" | "regular" | "long_hip" | "coat";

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
  readonly hemZone?: HemZone;
  /** Shoulder contour estimate for observation only. Never used to move the hem anchor. */
  readonly estimatedDrapeTakeupCm?: number;
  readonly hemPlacementDescription: string;
  readonly estimatedWaistY: number;
  readonly estimatedHipY: number;
  readonly cameraPerspective: CameraPerspectiveInfo;
  readonly warnings: readonly string[];
}

export function estimateDrapeTakeupCm(
  garment: Pick<GarmentMetricsInput, "category" | "sleeveLengthCm">,
): number | undefined {
  const category = garment.category ?? "";
  const isTee = /(?:\btee\b|t[- ]?shirt|短袖|[tT]恤)/i.test(category);
  const isJacket = /(?:jacket|夹克|外套)/i.test(category);
  const sleeve = garment.sleeveLengthCm;
  const radiusCm =
    isTee || (!category && sleeve !== undefined && sleeve <= 30)
      ? 3.5
      : isJacket || (!category && sleeve !== undefined && sleeve >= 45)
        ? 5
        : undefined;
  // Quarter-circle over the rounded shoulder: arc length minus projected drop.
  // The 3.5–5 cm radii are illustrative contour assumptions (light vs structured garment).
  return radiusCm === undefined ? undefined : roundTo(radiusCm * (Math.PI / 2 - 1), 1);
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
const PITCH_BLEND_LOW_ZERO = 0.68;
const PITCH_BLEND_LOW_FULL = 0.82;
const PITCH_BLEND_HIGH_FULL = 1.25;
const PITCH_BLEND_HIGH_ZERO = 1.45;
const DEFAULT_CHEST_PROTRUSION_CM = 11;
const MIN_CHEST_PROTRUSION_CM = 8;
const MAX_CHEST_PROTRUSION_CM = 16;
const MAX_PERSP_MAGNIFICATION = 1.18;
const PERSP_MIN_DENOM_CM = 30;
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

/**
 * 确定性 5 档全衣长分界：适配短款、常规上衣、盖臀长款及过膝风衣/大衣。
 */
export function classifyHemZone(hemOffsetFromWaistCm: number, hemOffsetFromHipCm: number): HemZone {
  if (hemOffsetFromWaistCm <= 4) {
    return "cropped";
  }
  if (hemOffsetFromHipCm < -2) {
    return "short";
  }
  if (hemOffsetFromHipCm <= 3) {
    return "regular";
  }
  if (hemOffsetFromHipCm <= 14) {
    return "long_hip";
  }
  return "coat";
}

function describeCoatRegion(hemOffsetFromHipCm: number): string {
  if (hemOffsetFromHipCm <= 28) {
    return "大腿中下段";
  }
  if (hemOffsetFromHipCm <= 42) {
    return "膝盖附近";
  }
  return "膝下小腿区段";
}

function describeHemPlacement(
  hemOffsetFromWaistCm: number,
  hemOffsetFromHipCm: number,
  hemZone: HemZone,
): string {
  const waistLabel =
    Math.abs(hemOffsetFromWaistCm) < 0.2
      ? "约齐自然腰线"
      : hemOffsetFromWaistCm >= 0
        ? `腰线下方约 ${formatCm(hemOffsetFromWaistCm)}cm`
        : `腰线上方约 ${formatCm(hemOffsetFromWaistCm)}cm`;

  const hipLabel =
    Math.abs(hemOffsetFromHipCm) < 0.2
      ? "约齐臀线"
      : hemOffsetFromHipCm >= 0
        ? `臀线下方约 ${formatCm(hemOffsetFromHipCm)}cm`
        : `臀线上方约 ${formatCm(hemOffsetFromHipCm)}cm`;

  let landmark: string;
  switch (hemZone) {
    case "cropped":
      landmark = "齐腰/露腰超短款，停在腰线附近或上方，完整露出下装腰头与胯部";
      break;
    case "short":
      landmark =
        "短款位置，盖过下装腰头、停在臀部上缘之上，露出胯部中下段与裆线（若原图下装本身带有门襟，则对照门襟中下段）";
      break;
    case "regular":
      landmark =
        "常规款位置，落在臀部中段附近，盖过腰头与上胯、露出裆底及下方（若原图下装本身带有门襟，则对照门襟中段）";
      break;
    case "long_hip":
      landmark =
        hemOffsetFromHipCm >= 8
          ? "盖臀长款，必须完全遮盖整个胯部与裆线，下摆垂落至大腿最上段（若原图下装本身带有门襟，则完整盖过门襟）"
          : "盖臀中长款，覆盖下装腰头与上中胯部至接近裆底及大腿最上段上缘（若原图下装本身带有门襟，则对照覆盖大部门襟）";
      break;
    case "coat":
      landmark = `长风衣/大衣款，按实际标定底边比例自然垂落至${describeCoatRegion(hemOffsetFromHipCm)}，严禁被截短到大腿最上段`;
      break;
  }

  return `下摆位于${waistLabel}、${hipLabel}：${landmark}`;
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
  if (body.shoulderToHipCm !== undefined) {
    return body.shoulderToHipCm;
  }
  const waistToHipCm = body.heightCm * WAIST_TO_HIP_RATIO;
  if (body.shoulderToWaistCm !== undefined) {
    return body.shoulderToWaistCm + waistToHipCm;
  }
  if (body.torsoLengthCm !== undefined) {
    return body.torsoLengthCm >= body.heightCm * 0.28
      ? body.torsoLengthCm
      : body.torsoLengthCm + waistToHipCm;
  }
  return body.heightCm * SHOULDER_TO_HIP_RATIO;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function computeTorsoScaleWeight(pitchScaleRatio: number): number {
  if (pitchScaleRatio <= PITCH_BLEND_LOW_ZERO || pitchScaleRatio >= PITCH_BLEND_HIGH_ZERO) {
    return 0;
  }
  if (pitchScaleRatio < PITCH_BLEND_LOW_FULL) {
    return smoothstep01(
      (pitchScaleRatio - PITCH_BLEND_LOW_ZERO) / (PITCH_BLEND_LOW_FULL - PITCH_BLEND_LOW_ZERO),
    );
  }
  if (pitchScaleRatio > PITCH_BLEND_HIGH_FULL) {
    return (
      1 -
      smoothstep01(
        (pitchScaleRatio - PITCH_BLEND_HIGH_FULL) / (PITCH_BLEND_HIGH_ZERO - PITCH_BLEND_HIGH_FULL),
      )
    );
  }
  return 1;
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

  const footSource = input.anchorSources?.footBottomY ?? "measured";
  const headSource = input.anchorSources?.headTopY ?? "measured";
  const hasReliableFullBodySpan =
    anchors.headTopY !== undefined &&
    anchors.footBottomY !== undefined &&
    input.photoMode !== "half_body" &&
    footSource !== "default" &&
    headSource !== "default";

  if (
    !hasReliableFullBodySpan &&
    (input.photoMode === "half_body" || footSource === "default" || headSource === "default")
  ) {
    warnings.push(
      "uncalibrated_default_anchors: 未提供实测全身头脚锚点，已按半身参考路径估算并降低置信度",
    );
  }

  if (
    hasReliableFullBodySpan &&
    anchors.headTopY !== undefined &&
    anchors.footBottomY !== undefined
  ) {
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
    let confidence: ProportionConfidence = "high";
    let confidenceScore = 0.95;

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

      // 连续平滑融合权重，消除 0.75/1.35 临界点的百像素硬切换跳变
      const weight = computeTorsoScaleWeight(pitchScaleRatio);
      pxPerCmY = pxPerCmYGlobal + weight * (pxPerCmYTorso - pxPerCmYGlobal);
      torsoLocalScaleUsed = weight >= 0.5;
      if (pitchScaleRatio < PITCH_LOCAL_SCALE_MIN || pitchScaleRatio > PITCH_LOCAL_SCALE_MAX) {
        warnings.push(
          `torso_pitch_scale_out_of_range: 躯干与全身局部比例比值(${roundTo(pitchScaleRatio, 3)})偏离常规区间 [${PITCH_LOCAL_SCALE_MIN}, ${PITCH_LOCAL_SCALE_MAX}]，已平滑衰减融合权重`,
        );
        confidence = "medium";
        confidenceScore = 0.72;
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
      confidence,
      confidenceScore,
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
  let distanceInputCm: number | undefined;
  let distanceSemantics: CameraPerspectiveInfo["distanceSemantics"];
  const isMirror = Boolean(
    camera?.isMirrorSelfie || camera?.distanceSemantics === "subject_to_mirror",
  );

  if (camera?.distanceCm !== undefined) {
    source = "user_manual";
    distanceInputCm = camera.distanceCm;
    distanceSemantics = isMirror ? "subject_to_mirror" : "optical_path";
    estimatedDistanceCm = isMirror ? camera.distanceCm * 2 : camera.distanceCm;
  } else if (
    focalLength35mm !== undefined &&
    vertical.referenceSpanDeltaY !== undefined &&
    vertical.referenceSpanHeightCm !== undefined
  ) {
    source = "exif";
    distanceSemantics = "exif_pinhole_proxy";
    const verticalSensorMm = computeEquivalentVerticalSensorMm(imageWidth, imageHeight);
    estimatedDistanceCm =
      (focalLength35mm / verticalSensorMm) *
      (vertical.referenceSpanHeightCm / vertical.referenceSpanDeltaY);
  } else if (camera?.distancePreset !== undefined) {
    source = "user_preset";
    distanceSemantics = "preset_optical";
    estimatedDistanceCm = PRESET_DISTANCE_CM[camera.distancePreset];
  }

  const deltaZCm =
    input.body.chestCm !== undefined
      ? Math.min(
          MAX_CHEST_PROTRUSION_CM,
          Math.max(MIN_CHEST_PROTRUSION_CM, (input.body.chestCm / (2 * Math.PI)) * 0.72),
        )
      : DEFAULT_CHEST_PROTRUSION_CM;

  // 单调连续且保守限幅的景深补偿曲线：消除 D ≈ Δz + 30 处的奇异阶跃跳变
  let frontPlaneMagnification = 1;
  if (estimatedDistanceCm !== undefined) {
    const safeDenom = Math.max(PERSP_MIN_DENOM_CM, estimatedDistanceCm - deltaZCm);
    const effectiveDistance = Math.max(estimatedDistanceCm, deltaZCm + PERSP_MIN_DENOM_CM);
    const rawMag = effectiveDistance / safeDenom;
    frontPlaneMagnification = Math.min(MAX_PERSP_MAGNIFICATION, Math.max(1, rawMag));
  }

  if (frontPlaneMagnification > PERSP_WARNING_THRESHOLD) {
    warnings.push(
      `close_range_perspective_compensated: 近距拍摄（实际光学距离约 ${Math.round(estimatedDistanceCm ?? 0)}cm）前片透视放大 ${roundTo((frontPlaneMagnification - 1) * 100, 1)}%，已按连续限幅曲线补偿投影尺寸`,
    );
  }

  const distanceCategory = classifyDistanceCategory(estimatedDistanceCm);
  const roundedDistance =
    estimatedDistanceCm !== undefined ? roundTo(estimatedDistanceCm, 1) : undefined;
  const roundedMag = roundTo(frontPlaneMagnification, 4);

  return {
    source,
    ...(focalLength35mm !== undefined ? { focalLength35mm: roundTo(focalLength35mm, 1) } : {}),
    ...(distanceInputCm !== undefined ? { distanceInputCm: roundTo(distanceInputCm, 1) } : {}),
    ...(roundedDistance !== undefined ? { estimatedDistanceCm: roundedDistance } : {}),
    ...(distanceSemantics !== undefined ? { distanceSemantics } : {}),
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
      isMirrorSelfie: isMirror,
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
  assertOptionalPositiveFinite("shoulderToWaistCm", input.body.shoulderToWaistCm);
  assertOptionalPositiveFinite("shoulderToHipCm", input.body.shoulderToHipCm);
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
  if (body.shoulderToWaistCm !== undefined) {
    shoulderToWaistCm = body.shoulderToWaistCm;
  } else if (body.shoulderToHipCm !== undefined) {
    shoulderToWaistCm = Math.max(10, body.shoulderToHipCm - waistToHipCm);
  } else if (body.torsoLengthCm !== undefined) {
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
  const measuredHipY =
    anchors.hipY !== undefined &&
    anchors.hipY > estimatedWaistY &&
    input.anchorSources?.hipY !== "default"
      ? anchors.hipY
      : undefined;
  const estimatedHipY = measuredHipY ?? estimatedWaistY + (waistToHipCm * pxPerCmY) / imageHeight;
  const hpsToWaistCm = shoulderToWaistCm + actualHpsOffsetCm;
  const hemOffsetFromWaistCm = roundTo(garment.garmentLengthCm - hpsToWaistCm, 1);
  const hemOffsetFromHipCm = roundTo(
    measuredHipY === undefined
      ? hemOffsetFromWaistCm - waistToHipCm
      : garment.garmentLengthCm - ((measuredHipY - topY) * imageHeight) / pxPerCmY,
    1,
  );
  const hemZone = classifyHemZone(hemOffsetFromWaistCm, hemOffsetFromHipCm);
  const hemPlacementDescription = describeHemPlacement(
    hemOffsetFromWaistCm,
    hemOffsetFromHipCm,
    hemZone,
  );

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
    hemZone,
    hemPlacementDescription,
    estimatedDrapeTakeupCm: estimateDrapeTakeupCm(garment),
    estimatedWaistY: roundTo(estimatedWaistY, 6),
    estimatedHipY: roundTo(estimatedHipY, 6),
    cameraPerspective,
    warnings,
  };
}
