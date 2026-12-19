import type {
  AssetInfo,
  BodyDomain,
  CandidateObjectiveScore,
  CompareGarment,
  ConfirmationResponse,
  CrownHeight,
  FaceShape,
  FitAdvice,
  FitFeedbackRecord,
  FitReason,
  FitResult,
  FootDomain,
  HairDensity,
  HairlineType,
  HairTexture,
  HeadFaceDomain,
  HistoryView,
  Offer,
  PreferenceReasonCode,
  PreviewBatchResult,
  PreviewCandidate,
  PreviewGenerateResult,
  PreviewInput,
  PreviewResult,
  PreviewSizeRow,
  PreviewStatus,
  ProfileView,
  ProviderFlavor,
  ProviderKind,
  ProviderListResponse,
  ProviderTestResult,
  ProviderView,
  PurchaseRecord,
  RecordPreferenceInput,
  RecordPreferenceResult,
  SaveProviderInput,
  SizeChartRow,
  UserPreferenceProfile,
} from "@freestyle/core/contracts";
import type { ProportionInput, ProportionResult } from "./lib/proportion";

export interface CostRangeUsd {
  readonly min: number;
  readonly max: number;
}

export interface CostRangeCny {
  readonly min: number;
  readonly max: number;
}

export interface CostBreakdown {
  readonly referenceImageCount: number;
  readonly outputUsd: CostRangeUsd;
  readonly inputImagesUsd: CostRangeUsd;
}

export type PreviewProportionPayload = ProportionResult & {
  readonly garmentLengthCm?: number;
  readonly sleeveLengthCm?: number;
};

export type ReferenceRoleType =
  | "subject"
  | "garment"
  | "size_chart"
  | "composite_base"
  | "outfit_item"
  | "history_tag";

export interface ReferenceRoleEntry {
  readonly assetId: string;
  readonly role: ReferenceRoleType;
  readonly label?: string;
  readonly slot?: string;
}

export type GarmentSizeSource = "manual" | "selected_row" | "first_row";

export interface GarmentSpecPayload {
  readonly fit?: string;
  readonly fabric?: string;
  readonly selectedSize?: string;
  readonly sizeSource?: GarmentSizeSource;
  readonly garmentLengthCm?: number;
  readonly garmentShoulderCm?: number;
  readonly garmentChestCm?: number;
  readonly sleeveLengthCm?: number;
}

export interface OutfitItemLayout {
  readonly centerX: number;
  readonly topY: number;
  readonly widthRatio: number;
  readonly heightRatio: number;
}

export interface PreviewCalibrationPayload {
  readonly photo: ProportionInput["photo"];
  readonly anchors: ProportionInput["anchors"];
  readonly body: Omit<ProportionInput["body"], "heightCm"> & {
    readonly heightCm?: number;
  };
  readonly garment: ProportionInput["garment"];
}

export interface OutfitItemMeasurementsInput {
  readonly lengthCm?: number;
  readonly shoulderWidthCm?: number;
  readonly chestCm?: number;
}

export interface OutfitItemPlacementInput {
  readonly x: number;
  readonly y: number;
  readonly widthRatio?: number;
  readonly heightRatio?: number;
}

export interface OutfitItemInput {
  readonly slot: string;
  readonly title?: string;
  readonly assetId?: string;
  readonly sleeveLengthCm?: number;
  readonly fit?: string;
  readonly fabric?: string;
  readonly layout?: OutfitItemLayout;
  readonly measurements?: OutfitItemMeasurementsInput;
  readonly placement?: OutfitItemPlacementInput;
}

export type ABMode = "same_spec" | "compare_spec";

export type CompareGarmentSpec = CompareGarment;

export type PreviewCandidateItem = Omit<
  PreviewCandidate,
  "label" | "mime" | "cached" | "proportion"
> & {
  readonly label?: PreviewCandidate["label"] | string;
  readonly mime?: string;
  readonly cached?: boolean;
  readonly provider?: string;
  readonly cacheKey?: string;
  readonly garment?: GarmentSpecPayload;
  readonly proportion?: PreviewProportionPayload;
};

export type VisualGuideMode = "off" | "auto_server" | "client_composite";

export type RecordPreferencePayload = RecordPreferenceInput;

export interface MirrorPreviewInput extends Omit<PreviewInput, "candidateCount" | "abMode"> {
  readonly quality?: string;
  readonly effectiveHeightCm?: number;
  readonly referenceRoles?: readonly ReferenceRoleEntry[];
  readonly garment?: GarmentSpecPayload;
  readonly item?: GarmentSpecPayload;
  readonly compositeAssetId?: string;
  readonly hasCompositeBase?: boolean;
  readonly visualGuideMode?: VisualGuideMode;
  readonly visualGuideAssetId?: string;
  readonly proportion?: PreviewProportionPayload;
  readonly calibration?: PreviewCalibrationPayload;
  readonly outfitItems?: readonly OutfitItemInput[];
  readonly width?: number;
  readonly height?: number;
  readonly forceRefresh?: boolean;
  readonly candidateCount?: 1 | 2;
  readonly abMode?: ABMode;
  readonly compareGarment?: CompareGarmentSpec;
}

export type PreviewGeneratePayload = MirrorPreviewInput;

export type MirrorPreviewStatus = PreviewStatus & {
  readonly estimatedCostUsd?: CostRangeUsd;
  readonly estimatedCostCny?: CostRangeCny;
  readonly usdToCny?: number;
  readonly currencyDisplay?: string;
  readonly costBreakdown?: CostBreakdown;
  readonly cacheHit?: boolean;
  readonly pricingNote?: string;
};

export interface PreviewFailureDetail {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;
  readonly maxReferences?: number;
  readonly actualReferences?: number;
}

export type EvaluatorStatus = PreviewBatchResult["evaluatorStatus"];

export type MirrorPreviewResult = PreviewResult & {
  readonly cached?: boolean;
  readonly cacheKey?: string;
  readonly error?: PreviewFailureDetail;
  readonly batchId?: string;
  readonly candidates?: readonly PreviewCandidateItem[];
  readonly recommendedVariantIndex?: number;
  readonly evaluatorStatus?: EvaluatorStatus;
};

export type PreviewEstimateInput = Omit<Partial<MirrorPreviewInput>, "scene"> & {
  readonly scene?: PreviewInput["scene"];
  readonly quality?: string;
  readonly referenceImageCount?: number;
};

export type PreviewEstimatePayload = PreviewEstimateInput;

export interface PreviewEstimate {
  readonly configured: boolean;
  readonly provider?: string;
  readonly label?: string;
  readonly model?: string;
  readonly message?: string;
  readonly error?: PreviewFailureDetail;
  readonly resolution: {
    readonly width: number;
    readonly height: number;
  };
  readonly cacheHit: boolean;
  readonly cacheKey?: string;
  readonly cachedAssetId?: string;
  readonly estimatedCostUsd?: CostRangeUsd;
  readonly estimatedCostCny?: CostRangeCny;
  readonly usdToCny?: number;
  readonly currencyDisplay?: string;
  readonly costBreakdown?: CostBreakdown;
  readonly pricingNote?: string;
  readonly proportion?: PreviewProportionPayload;
}

export type FitStyle = "slim" | "regular" | "oversized";

export interface ParsedUpperItem {
  readonly price?: number;
  readonly title?: string;
  readonly brand?: string;
  readonly category: string;
  readonly imageUrl?: string;
  readonly garmentLengthCm?: number;
  readonly garmentChestCm?: number;
  readonly garmentShoulderCm?: number;
  readonly sleeveLengthCm?: number;
  readonly fitStyle?: FitStyle;
  readonly fabric?: string;
  readonly sizeChart: readonly SizeChartRow[];
}

export interface ParseUrlInput {
  readonly url: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export interface ParseUrlOutput {
  readonly parseStatus: "parsed" | "partial" | "blocked_needs_fallback";
  readonly blockReason?:
    | "login_wall"
    | "captcha"
    | "js_rendered"
    | "no_size_chart"
    | "network_error"
    | "unsupported_url";
  readonly platformHint?: string;
  readonly recommendedFallback?: "paste_images";
  readonly status: "succeeded" | "partial" | "fallback_required";
  readonly url: string;
  readonly sourceMode: "llm_enhanced" | "html_rules" | "fallback";
  readonly item?: ParsedUpperItem;
  readonly sizeTableSnippet?: string;
  readonly missingFields: readonly string[];
  readonly reason?: string;
  readonly message?: string;
  readonly fallbackHint?: string;
}

export interface GarmentImagesInput {
  readonly garmentAssetId?: string;
  readonly sizeChartAssetId?: string;
  readonly hints?: string;
}
export type GarmentImagesOutput =
  | {
      readonly ocrStatus: "parsed";
      readonly name?: string;
      readonly category?: string;
      readonly fit?: FitStyle;
      readonly sizeRows?: readonly {
        size: string;
        garmentLengthCm?: number;
        chestCm?: number;
        shoulderCm?: number;
        sleeveLengthCm?: number;
      }[];
    }
  | {
      readonly ocrStatus: "vlm_unconfigured" | "unreadable";
      readonly fallbackAction: "manual_fill";
    };
export function parseGarmentImages(input: GarmentImagesInput) {
  return callCapability<GarmentImagesOutput>("item.parseGarmentImages", input);
}

export interface ParseImageInput {
  readonly assetId: string;
  readonly hints?: string;
}

export interface ParseImageOutput {
  readonly status: "succeeded" | "partial" | "fallback_required" | "failed";
  readonly assetId: string;
  readonly item?: ParsedUpperItem;
  readonly confidence: number;
  readonly missingFields: readonly string[];
  readonly notes?: string;
  readonly reason?: string;
  readonly message?: string;
  readonly fallbackHint?: string;
}

export interface AdviseFitInput {
  readonly offer?: Offer;
  readonly item?: ParsedUpperItem;
  readonly selectedSize?: string;
  readonly notes?: string;
}

export interface FitRiskPoints {
  readonly chest?: string;
  readonly shoulder?: string;
  readonly length?: string;
  readonly general: readonly string[];
}

export interface CacheTelemetry {
  readonly prefixHash?: string;
  readonly promptTokens?: number;
  readonly cachedPromptTokens?: number;
  readonly cacheHitRate?: number;
}

export interface AdviseFitOutput {
  readonly mode: "llm" | "rule_fallback";
  readonly verdict: "recommended" | "caution" | "not_recommended";
  readonly recommendedSize?: string;
  readonly summary: string;
  readonly riskPoints: FitRiskPoints;
  readonly pitfallTips: readonly string[];
  readonly deterministic: {
    readonly score: number;
    readonly confidence: number;
    readonly pick?: string;
    readonly reasons: readonly string[];
  };
  readonly cacheTelemetry?: CacheTelemetry;
}

export type AdviseItemFitResult = AdviseFitOutput;

export interface WardrobeMeasurements {
  readonly lengthCm?: number;
  readonly chestCm?: number;
  readonly shoulderWidthCm?: number;
  readonly sleeveLengthCm?: number;
  readonly waistCm?: number;
  readonly hipCm?: number;
  readonly sizeLabel?: string;
  readonly sizeChart?: readonly SizeChartRow[];
  readonly extra?: Readonly<Record<string, number>>;
}

export interface WardrobeProportion {
  readonly widthRatio?: number;
  readonly heightRatio?: number;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly aspectRatio?: number;
  readonly metrics?: Readonly<Record<string, number>>;
  readonly notes?: string;
}

export interface WardrobeItem {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly brand?: string;
  readonly sourceUrl?: string;
  readonly assetId?: string;
  readonly measurements: WardrobeMeasurements;
  readonly proportion?: WardrobeProportion;
  readonly tags: readonly string[];
  readonly notes?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WardrobeItemsListInput {
  readonly category?: string;
  readonly query?: string;
  readonly limit?: number;
}

export interface WardrobeItemsListOutput {
  readonly items: readonly WardrobeItem[];
}

export interface WardrobeItemUpsertInput {
  readonly id?: string;
  readonly category: string;
  readonly title: string;
  readonly brand?: string;
  readonly sourceUrl?: string;
  readonly assetId?: string;
  readonly measurements?: WardrobeMeasurements;
  readonly proportion?: WardrobeProportion;
  readonly tags?: readonly string[];
  readonly notes?: string;
}

export interface WardrobeDeleteOutput {
  readonly id: string;
  readonly deleted: boolean;
}

export interface WardrobeCalibrationPoint {
  readonly x: number;
  readonly y: number;
}

export interface WardrobeCalibration {
  readonly personHeightCm?: number;
  readonly shoulderWidthCm?: number;
  readonly topAnchor?: WardrobeCalibrationPoint;
  readonly bottomAnchor?: WardrobeCalibrationPoint;
  readonly shoulderLeft?: WardrobeCalibrationPoint;
  readonly shoulderRight?: WardrobeCalibrationPoint;
  readonly waistAnchor?: WardrobeCalibrationPoint;
  readonly hipAnchor?: WardrobeCalibrationPoint;
  readonly pixelsPerCm: number;
  readonly scale?: number;
}

export interface WardrobeLayer {
  readonly id?: string;
  readonly itemId: string;
  readonly x: number;
  readonly y: number;
  readonly widthRatio?: number;
  readonly heightRatio?: number;
  readonly scale?: number;
  readonly rotationDeg?: number;
  readonly zIndex?: number;
  readonly visible?: boolean;
}

export type WardrobeScene = "outfit" | "apparel" | "hair" | "mirror";

export interface WardrobeOutfit {
  readonly id: string;
  readonly name: string;
  readonly scene: WardrobeScene;
  readonly personAssetId?: string;
  readonly calibration?: Omit<WardrobeCalibration, "pixelsPerCm"> & {
    readonly pixelsPerCm?: number;
  };
  readonly layers: readonly WardrobeLayer[];
  readonly compositeAssetId?: string;
  readonly previewAssetId?: string;
  readonly itemIds: readonly string[];
  readonly notes?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WardrobeOutfitsListInput {
  readonly scene?: WardrobeScene;
  readonly query?: string;
  readonly limit?: number;
}

export interface WardrobeOutfitsListOutput {
  readonly outfits: readonly WardrobeOutfit[];
}

export interface WardrobeOutfitUpsertInput {
  readonly id?: string;
  readonly name: string;
  readonly scene?: WardrobeScene;
  readonly personAssetId?: string;
  readonly calibration?: Omit<WardrobeCalibration, "pixelsPerCm"> & {
    readonly pixelsPerCm?: number;
  };
  readonly layers?: readonly WardrobeLayer[];
  readonly compositeAssetId?: string;
  readonly previewAssetId?: string;
  readonly itemIds?: readonly string[];
  readonly notes?: string;
}

export type {
  AssetInfo,
  BodyDomain,
  CandidateObjectiveScore,
  CompareGarment,
  CrownHeight,
  FaceShape,
  FitAdvice,
  FitFeedbackRecord,
  FitReason,
  FitResult,
  FootDomain,
  HairDensity,
  HairlineType,
  HairTexture,
  HeadFaceDomain,
  HistoryView,
  Offer,
  PreferenceReasonCode,
  PreviewBatchResult,
  PreviewCandidate,
  PreviewGenerateResult,
  PreviewInput,
  PreviewResult,
  PreviewSizeRow,
  PreviewStatus,
  ProfileView,
  ProviderFlavor,
  ProviderKind,
  ProviderTestResult,
  ProviderView,
  PurchaseRecord,
  RecordPreferenceInput,
  RecordPreferenceResult,
  SaveProviderInput,
  SizeChartRow,
  UserPreferenceProfile,
};

export const FACE_SHAPES = [
  { value: "oval", label: "鹅蛋脸" },
  { value: "round", label: "圆脸" },
  { value: "square", label: "方脸" },
  { value: "heart", label: "心形脸" },
  { value: "long", label: "长脸" },
  { value: "diamond", label: "菱形脸" },
] as const satisfies readonly { value: FaceShape; label: string }[];

export const HAIR_DENSITIES = [
  { value: "sparse", label: "偏少" },
  { value: "medium", label: "适中" },
  { value: "thick", label: "偏多" },
] as const satisfies readonly { value: HairDensity; label: string }[];

export const HAIR_TEXTURES = [
  { value: "fine_soft", label: "细软" },
  { value: "normal", label: "中性" },
  { value: "coarse_hard", label: "粗硬" },
  { value: "curly", label: "自然卷" },
] as const satisfies readonly { value: HairTexture; label: string }[];

export const HAIR_LINES = [
  { value: "normal", label: "标准" },
  { value: "high", label: "偏高" },
  { value: "low", label: "偏低" },
  { value: "receding_m", label: "M 型/后移" },
] as const satisfies readonly { value: HairlineType; label: string }[];

export const CROWN_HEIGHTS = [
  { value: "flat", label: "偏扁平" },
  { value: "normal", label: "标准" },
  { value: "high", label: "高颅顶" },
] as const satisfies readonly { value: CrownHeight; label: string }[];

export function assetUrl(assetId: string): string {
  return `/api/assets/${encodeURIComponent(assetId)}`;
}

async function readErrorMessage(response: Response, fallbackPrefix: string): Promise<string> {
  const text = await response.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: string; detail?: string };
      if (parsed.message) {
        return parsed.message;
      }
      if (parsed.error && parsed.detail) {
        return `${parsed.error}：${parsed.detail}`;
      }
      if (parsed.error) {
        return parsed.error;
      }
    } catch {
      const trimmed = text.trim();
      if (trimmed && !trimmed.startsWith("<")) {
        return trimmed.slice(0, 180);
      }
    }
  }
  return `${fallbackPrefix}（HTTP ${response.status}）`;
}

async function requestSettings<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "服务请求失败"));
  }
  return (await response.json()) as T;
}

export async function listProviders(): Promise<ProviderView[]> {
  const body = await requestSettings<ProviderListResponse>("/api/settings/providers");
  return body.providers ?? [];
}

export async function saveProvider(id: string, input: SaveProviderInput): Promise<ProviderView[]> {
  const body = await requestSettings<ProviderListResponse>(
    `/api/settings/providers/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return body.providers ?? [];
}

export async function removeProvider(id: string): Promise<ProviderView[]> {
  const body = await requestSettings<ProviderListResponse>(
    `/api/settings/providers/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  return body.providers ?? [];
}

export async function setDefaultProvider(
  kind: ProviderKind,
  id: string | undefined,
): Promise<ProviderView[]> {
  const body = await requestSettings<ProviderListResponse>("/api/settings/default", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, id }),
  });
  return body.providers ?? [];
}

export async function testProvider(id: string): Promise<ProviderTestResult> {
  return await requestSettings<ProviderTestResult>(
    `/api/settings/providers/${encodeURIComponent(id)}/test`,
    { method: "POST" },
  );
}

export async function uploadAsset(blob: Blob, filename = "upload"): Promise<AssetInfo> {
  const body = new FormData();
  body.append("file", blob, filename);
  const response = await fetch("/api/assets", { method: "POST", body });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as
      | { message?: string; error?: string }
      | undefined;
    throw new Error(detail?.message ?? detail?.error ?? `上传失败（HTTP ${response.status}）`);
  }
  return (await response.json()) as AssetInfo;
}

export async function downloadAsset(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载生成图片失败（HTTP ${response.status}）`);
  }
  return await response.blob();
}

export async function getPreviewStatus(input?: {
  width?: number;
  height?: number;
}): Promise<MirrorPreviewStatus> {
  return await callCapability<MirrorPreviewStatus>("preview.status", input ?? {});
}

export async function estimatePreview(input?: PreviewEstimateInput): Promise<PreviewEstimate> {
  return await callCapability<PreviewEstimate>("preview.estimate", input ?? {});
}

export async function parseItemUrl(input: ParseUrlInput): Promise<ParseUrlOutput> {
  return await callCapability<ParseUrlOutput>("item.parse_url", input);
}

export async function parseItemImage(input: ParseImageInput): Promise<ParseImageOutput> {
  return await callCapability<ParseImageOutput>("item.parse_image", input);
}

export async function adviseItemFit(input: AdviseFitInput): Promise<AdviseFitOutput> {
  return await callCapability<AdviseFitOutput>("item.advise_fit", input);
}

export async function listWardrobeItems(
  input?: WardrobeItemsListInput,
): Promise<WardrobeItemsListOutput> {
  return await callCapability<WardrobeItemsListOutput>("wardrobe.items.list", input ?? {});
}

export async function upsertWardrobeItem(input: WardrobeItemUpsertInput): Promise<WardrobeItem> {
  return await callCapability<WardrobeItem>("wardrobe.items.upsert", input);
}

export async function deleteWardrobeItem(id: string): Promise<WardrobeDeleteOutput> {
  return await callCapability<WardrobeDeleteOutput>("wardrobe.items.delete", { id });
}

export async function listWardrobeOutfits(
  input?: WardrobeOutfitsListInput,
): Promise<WardrobeOutfitsListOutput> {
  return await callCapability<WardrobeOutfitsListOutput>("wardrobe.outfits.list", input ?? {});
}

export async function upsertWardrobeOutfit(
  input: WardrobeOutfitUpsertInput,
): Promise<WardrobeOutfit> {
  return await callCapability<WardrobeOutfit>("wardrobe.outfits.upsert", input);
}

export async function deleteWardrobeOutfit(id: string): Promise<WardrobeDeleteOutput> {
  return await callCapability<WardrobeDeleteOutput>("wardrobe.outfits.delete", { id });
}

export async function requestConfirmation(capabilityId: string): Promise<string> {
  const response = await fetch("/api/confirmations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capabilityId }),
  });
  if (!response.ok) {
    throw new Error(`确认签发失败（HTTP ${response.status}）`);
  }
  const body = (await response.json()) as Partial<ConfirmationResponse>;
  if (!body.token) {
    throw new Error("确认签发失败：未返回令牌");
  }
  return body.token;
}

export async function generatePreview(
  input: MirrorPreviewInput,
  options?: { readonly confirmMessage?: string },
): Promise<MirrorPreviewResult> {
  const promptText = options?.confirmMessage ?? "将调用生图服务（可能出网或产生费用）。确认继续？";
  if (!window.confirm(promptText)) {
    throw new Error("已取消生成");
  }
  const confirmToken = await requestConfirmation("preview.generate");
  return await callCapability<MirrorPreviewResult>("preview.generate", { ...input, confirmToken });
}

export type PosePresetId =
  | "natural_candid"
  | "ai_freestyle"
  | "three_quarter_turn"
  | "hands_in_pockets"
  | "walking_stride"
  | "slight_lean"
  | "back_three_quarter";

export interface ScenePresetItem {
  readonly id: string;
  readonly name: string;
  readonly nameEn?: string;
  readonly description?: string;
  readonly source: "builtin" | "custom" | "folder";
  readonly promptText?: string;
  readonly tags?: readonly string[];
}

export interface ScenePresetsOutput {
  readonly scenesDir: string;
  readonly presets: readonly ScenePresetItem[];
}

export async function listScenePresets(): Promise<ScenePresetsOutput> {
  return await callCapability<ScenePresetsOutput>("preview.listScenePresets", {});
}

export interface CustomSceneInput {
  readonly id?: string;
  readonly name: string;
  readonly promptText: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}
export function saveCustomScene(input: CustomSceneInput) {
  return callCapability<ScenePresetItem>("preview.saveCustomScene", input);
}
export function deleteCustomScene(id: string) {
  return callCapability<{ deleted: boolean }>("preview.deleteCustomScene", { id });
}

export interface PoseDerivePayload {
  readonly anchorResultAssetId: string;
  readonly originalSubjectAssetId?: string;
  readonly posePreset: PosePresetId;
  readonly customPoseNote?: string;
  readonly framing?: "full" | "mid";
  readonly preserveBackground?: boolean;
  readonly scenePresetId?: string;
  readonly garmentSummary?: string;
  readonly sourceDimensions?: {
    readonly width: number;
    readonly height: number;
  };
  readonly quality?: "low" | "medium" | "high" | "x-high" | "max";
  readonly complexity?: PreviewInput["complexity"];
  readonly forceRefresh?: boolean;
  readonly candidateCount?: 1 | 2;
  readonly abMode?: ABMode;
  readonly compareGarment?: CompareGarmentSpec;
}

export async function recordPreference(
  payload: RecordPreferencePayload,
): Promise<RecordPreferenceResult> {
  return await callCapability<RecordPreferenceResult>("preview.recordPreference", payload);
}

export async function getPreferenceProfile(category?: string): Promise<UserPreferenceProfile> {
  return await callCapability<UserPreferenceProfile>(
    "preview.getPreferenceProfile",
    category ? { category } : {},
  );
}

export async function estimatePosePreview(payload: PoseDerivePayload): Promise<PreviewEstimate> {
  return await callCapability<PreviewEstimate>("preview.estimatePose", payload);
}

export async function derivePosePreview(
  payload: PoseDerivePayload,
  options?: { readonly confirmMessage?: string },
): Promise<MirrorPreviewResult> {
  const promptText =
    options?.confirmMessage ?? "将基于已锁定试穿锚点衍生多姿势效果图（可能产生费用）。确认继续？";
  if (!window.confirm(promptText)) {
    throw new Error("已取消衍生");
  }
  const confirmToken = await requestConfirmation("preview.derivePose");
  return await callCapability<MirrorPreviewResult>("preview.derivePose", {
    ...payload,
    confirmToken,
  });
}

export type LookMode = "auto_pipeline" | "subject_only";
export interface LookInput extends Omit<PoseDerivePayload, "anchorResultAssetId" | "posePreset"> {
  readonly mode?: LookMode;
  readonly posePreset?: PosePresetId;
  readonly anchorResultAssetId?: string;
  readonly stage1?: Omit<MirrorPreviewInput, "scene" | "subjectAssetId"> & {
    readonly scene?: "apparel" | "outfit";
    readonly subjectAssetId?: string;
  };
}
interface LookTrace {
  readonly route: "subject_only_stage2" | "reuse_anchor_stage2_only" | "chain_stage1_then_stage2";
  readonly pipelineTrace: readonly {
    stage: "stage1" | "stage2";
    cached: boolean;
    elapsedMs?: number;
    estimatedCostUsd: CostRangeUsd;
    warnings?: readonly string[];
  }[];
  readonly resolvedAnchor?: PreviewCandidate;
  readonly message?: string;
  readonly error?: PreviewFailureDetail;
}
export interface LookEstimate extends LookTrace {
  readonly creativePlanner?: "llm" | "image";
  readonly configured: boolean;
  readonly cacheHit: boolean;
  readonly provider?: string;
  readonly model?: string;
  readonly estimatedCostUsd?: CostRangeUsd;
  readonly estimatedCostCny?: CostRangeCny;
  readonly currencyDisplay?: string;
}
export type LookPoseResult =
  | (PreviewBatchResult & {
      readonly status: "succeeded";
      readonly assetId?: string;
      readonly url?: string;
      readonly mime?: string;
      readonly provider: string;
      readonly label?: string;
      readonly prompt?: string;
      readonly cached?: boolean;
      readonly cacheKey?: string;
      readonly resolution: PreviewEstimate["resolution"];
      readonly estimatedCostUsd: CostRangeUsd;
      readonly estimatedCostCny: CostRangeCny;
      readonly usdToCny: number;
      readonly currencyDisplay: string;
      readonly costBreakdown: CostBreakdown;
      readonly pricingNote: string;
    })
  | (Partial<PreviewBatchResult> &
      (
        | {
            readonly status: "failed";
            readonly message: string;
            readonly error: PreviewFailureDetail;
          }
        | { readonly status: "unconfigured"; readonly message: string }
      ));
export interface LookOutput extends LookTrace {
  readonly status: "succeeded" | "failed" | "unconfigured";
  readonly result?: LookPoseResult;
}
export function estimateLook(payload: LookInput) {
  return callCapability<LookEstimate>("preview.estimateLook", payload);
}
export async function generateLook(payload: LookInput, options: { confirmMessage: string }) {
  if (!window.confirm(options.confirmMessage)) throw new Error("已取消衍生");
  const confirmToken = await requestConfirmation("preview.generateLook");
  return callCapability<LookOutput>("preview.generateLook", { ...payload, confirmToken });
}

export type MotionMode = "single_image_motion" | "first_last_frame_turn";
export type MotionPresetId = "subtle_breeze" | "slow_turn" | "casual_walk" | "fabric_showcase";

export interface MotionCreatePayload {
  readonly startAssetId: string;
  readonly endAssetId?: string;
  readonly mode: MotionMode;
  readonly motionPreset: MotionPresetId;
  readonly durationSec?: 3 | 5;
  readonly customMotionNote?: string;
  readonly forceRefresh?: boolean;
}

export interface MotionEstimateOutput extends PreviewEstimate {
  readonly available?: boolean;
  readonly reason?: string;
}

export interface MotionCreateOutput {
  readonly status: "queued" | "running" | "succeeded" | "failed" | "unavailable";
  readonly available?: boolean;
  readonly reason?: string;
  readonly jobId?: string;
  readonly assetId?: string;
  readonly url?: string;
  readonly mime?: string;
  readonly message?: string;
  readonly error?: PreviewFailureDetail;
}

export interface MotionJobOutput {
  readonly jobId: string;
  readonly status: "queued" | "running" | "succeeded" | "failed" | "unavailable";
  readonly available?: boolean;
  readonly reason?: string;
  readonly assetId?: string;
  readonly url?: string;
  readonly mime?: string;
  readonly message?: string;
  readonly error?: PreviewFailureDetail;
}

export async function estimateMotionPreview(
  payload: MotionCreatePayload,
): Promise<MotionEstimateOutput> {
  return await callCapability<MotionEstimateOutput>("preview.estimateMotion", payload);
}

export async function createMotionPreview(
  payload: MotionCreatePayload,
  options?: { readonly confirmMessage?: string },
): Promise<MotionCreateOutput> {
  const promptText =
    options?.confirmMessage ?? "将基于试穿图生成实况动图/短视频（可能出网或产生费用）。确认继续？";
  if (!window.confirm(promptText)) {
    throw new Error("已取消生成动图");
  }
  const confirmToken = await requestConfirmation("preview.createMotion");
  return await callCapability<MotionCreateOutput>("preview.createMotion", {
    ...payload,
    confirmToken,
  });
}

export async function getMotionJob(jobId: string): Promise<MotionJobOutput> {
  return await callCapability<MotionJobOutput>("preview.getMotionJob", { jobId });
}

export async function callCapability<T>(id: string, input?: unknown): Promise<T> {
  const response = await fetch(`/api/capabilities/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, `调用 ${id} 失败`));
  }
  return (await response.json()) as T;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
