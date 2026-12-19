import type {
  FitStyle,
  MotionMode,
  MotionPresetId,
  PosePresetId,
  PreviewProportionPayload,
  ScenePresetItem,
} from "../../api";

export const DEFAULT_STUDIO_SCENE_PRESETS: readonly ScenePresetItem[] = [
  { id: "keep_original", name: "保持原图背景", source: "builtin" },
  { id: "minimal_studio", name: "极简棚拍灰底", source: "builtin" },
  { id: "city_overcast_street", name: "城市阴天街拍", source: "builtin" },
  { id: "cafe_window_daylight", name: "落地窗咖啡馆", source: "builtin" },
  { id: "park_dappled_shade", name: "林荫公园自然光", source: "builtin" },
  { id: "blue_hour_avenue", name: "蓝调傍晚街景", source: "builtin" },
];

export type StudioVariant = "a" | "b";

export type StudioTabId = "calibration" | "apparel" | "outfit" | "poses" | "motion";

export type StudioFraming = "full" | "mid" | "detail";

export type StudioStageView = "subject" | "anchor" | PosePresetId | "motion";

export type StudioStageTransition = "wipe" | "crossfade" | "none";

export type StudioAccordionKey = "piece" | "physics" | "advice";

export interface StudioTabMeta {
  readonly id: StudioTabId;
  readonly label: string;
}

export const STUDIO_TABS: readonly StudioTabMeta[] = [
  { id: "calibration", label: "档案标定" },
  { id: "apparel", label: "单品试穿" },
  { id: "outfit", label: "综合搭配" },
  { id: "poses", label: "多姿势延展" },
  { id: "motion", label: "实况动图" },
];

export interface PosePresetMeta {
  readonly id: PosePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const DEFAULT_POSE = "natural_candid";
export const POSE_PRESETS: readonly PosePresetMeta[] = [
  { id: DEFAULT_POSE, label: "自然抓拍", shortLabel: "抓拍", description: "自然放松的瞬间" },
  {
    id: "three_quarter_turn",
    label: "45° 侧身转身",
    shortLabel: "45° 侧身",
    description: "肩胯轻转展示侧面垂坠与胸肩余量",
  },
  {
    id: "hands_in_pockets",
    label: "自然插兜",
    shortLabel: "自然插兜",
    description: "单/双手轻插裤袋，检验下摆堆叠变化",
  },
  {
    id: "walking_stride",
    label: "自然迈步",
    shortLabel: "自然迈步",
    description: "街头行走动态，查看衣摆摆动与协调度",
  },
  {
    id: "slight_lean",
    label: "轻俯身前倾",
    shortLabel: "轻俯前倾",
    description: "微前倾互动视角，测试肩线与衣领贴合度",
  },
  {
    id: "back_three_quarter",
    label: "侧后视角",
    shortLabel: "侧后视角",
    description: "半转身查看背部廓形、肩背展平与后衣长",
  },
];

export const POSE_VIEWS: readonly PosePresetMeta[] = [
  ...POSE_PRESETS,
  {
    id: "ai_freestyle",
    label: "AI 自由发挥",
    shortLabel: "自由发挥",
    description: "由模型构思场景、姿势和氛围",
  },
];

export interface MotionPresetMeta {
  readonly id: MotionPresetId;
  readonly label: string;
  readonly description: string;
}

export const MOTION_PRESETS: readonly MotionPresetMeta[] = [
  { id: "subtle_breeze", label: "微风轻拂", description: "自然呼吸、发丝与衣摆微动" },
  { id: "slow_turn", label: "缓慢转身", description: "平缓转向展现 360° 版型垂坠" },
  { id: "casual_walk", label: "松弛漫步", description: "自然迈步动态，测试走动摆幅" },
  { id: "fabric_showcase", label: "面料垂感", description: "展示肩袖纹理与下摆质感" },
];

export const MOTION_MODE_OPTIONS: readonly {
  readonly id: MotionMode;
  readonly label: string;
}[] = [
  { id: "single_image_motion", label: "单图微动" },
  { id: "first_last_frame_turn", label: "首尾帧转身" },
];

export const STUDIO_WARDROBE_CATEGORIES = [
  { id: "all", label: "全部" },
  { id: "top", label: "上衣" },
  { id: "outerwear", label: "外套" },
  { id: "bottom", label: "下装" },
  { id: "dress", label: "连衣裙" },
  { id: "shoes", label: "鞋履" },
  { id: "bag", label: "包袋" },
  { id: "accessory", label: "配饰" },
] as const;

export const STUDIO_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  all: "全部",
  top: "上衣",
  outerwear: "外套",
  bottom: "下装",
  dress: "连衣裙",
  shoes: "鞋履",
  bag: "包袋",
  accessory: "配饰",
};

export interface StudioHotspotItem {
  readonly id: "upper" | "lower" | "hem";
  readonly xPct: number;
  readonly yPct: number;
  readonly title: string;
  readonly summary: string;
  readonly detail: string;
  readonly accordionTarget: StudioAccordionKey;
}

export interface StudioApparelFormState {
  readonly garmentPhotoId?: string;
  readonly garmentAssetId?: string;
  readonly garmentRefRole: "garment" | "size_chart";
  readonly selectedWardrobeItemId?: string;
  readonly title: string;
  readonly brand: string;
  readonly selectedSize: string;
  readonly garmentLengthCm: number;
  readonly garmentShoulderCm: number;
  readonly garmentChestCm: number;
  readonly sleeveLengthCm?: number;
  readonly fitStyle: "" | FitStyle;
  readonly fabric: string;
}

export interface StudioAnchorState {
  readonly sourceKey?: string;
  readonly scene: "apparel" | "outfit";
  readonly assetId: string;
  readonly localPhotoId: string;
  readonly url: string;
  readonly providerLabel?: string;
  readonly cached?: boolean;
  readonly proportion?: PreviewProportionPayload;
  readonly garmentSummary: string;
}

export interface StudioToastState {
  readonly text: string;
  readonly isError?: boolean;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export interface StudioCompareGarmentForm {
  readonly selectedSize: string;
  readonly garmentLengthCm: number;
  readonly garmentChestCm: number;
  readonly garmentShoulderCm?: number;
  readonly sleeveLengthCm?: number;
  readonly fitStyle?: "" | FitStyle;
}

export interface StudioMotionResult {
  readonly status: "idle" | "queued" | "running" | "succeeded" | "failed" | "unavailable";
  readonly available?: boolean;
  readonly reason?: string;
  readonly jobId?: string;
  readonly assetId?: string;
  readonly url?: string;
  readonly mime?: string;
  readonly message?: string;
}
