import {
  calibrateGarmentProportion,
  classifyHemZone,
  estimateDrapeTakeupCm,
  type ProportionInput,
} from "@freestyle/fit-kit";
import {
  type AssetStore,
  type Ctx,
  defaultApparelComplexity,
  defineCapability,
  defineModule,
  type FitEvaluatorPort,
  type HistoryView,
  ImageComplexitySchema,
  ImageGenerationError,
  type ImageGenerator,
  ImageQualitySchema,
  type ImageRef,
  type ImageRequest,
  type JobStore,
  type LLMProvider,
  ModuleManifest,
  PreviewBatchInput,
  PreviewBatchResult,
  PreviewFailure,
  PreviewGenerateResult,
  type ProfileView,
  ProportionResultSchema,
  type ProviderRuntime,
  type PurchaseRecord,
  type VideoGenPort,
  VisualGuideMode,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import {
  coalesceCandidate,
  combineQuotes,
  estimateBatch,
  scoreBatch,
  settleCandidates,
  toCandidate,
} from "./batch";
import {
  buildCandidateCacheKey,
  computeBytesSha256,
  lookupValidCache,
  peekCacheHit,
  previewMigrations,
  saveCacheEntry,
} from "./cache";
import {
  CostBreakdownSchema,
  CostRangeSchema,
  checkReferenceLimit,
  failureDetails,
  resolveImageExecution,
  UNCONFIGURED_MESSAGE,
} from "./execution";
import { registerFaceCapability } from "./faces";
import { registerMotionCapabilities } from "./motion";
import { registerLookCapabilities } from "./pipeline";
import { registerPoseCapabilities } from "./pose";
import { registerPreferenceCapabilities } from "./preferences";
import { estimateGenerationCost, type PricingTierRule, resolveResolution } from "./pricing";
import { buildPrompt, type PreviewProportionSpec, type ResolvedReference } from "./prompts";
import { createSceneRegistry, registerSceneCapability } from "./scene-registry";
import { canGuideAnchor, resolveVisualGuide } from "./visual-guide";

const manifest = ModuleManifest.parse(rawManifest);

const SizeChartInputRow = z.object({
  label: z.string().min(1),
  measurements: z.record(z.string(), z.number().positive()),
});

const GarmentDetails = {
  fit: z.string().optional(),
  fabric: z.string().optional(),
  selectedSize: z.string().optional(),
  sizeSource: z.enum(["manual", "selected_row", "first_row"]).optional(),
};
const GarmentMetrics = {
  garmentLengthCm: z.number().positive(),
  garmentShoulderCm: z.number().positive(),
  garmentChestCm: z.number().positive(),
  sleeveLengthCm: z.number().positive().optional(),
};
const GarmentInputSchema = z.object({ ...GarmentMetrics, ...GarmentDetails }).partial();
const ReferenceRoleSchema = z.object({
  assetId: z.string().min(1),
  role: z.enum([
    "subject",
    "garment",
    "size_chart",
    "composite_base",
    "outfit_item",
    "history_tag",
  ]),
  label: z.string().optional(),
  slot: z.string().optional(),
});

const CameraInputSchema = z.object({
  focalLength35mm: z.number().positive().optional(),
  distancePreset: z.enum(["close_mirror", "standard", "far_telephoto"]).optional(),
  distanceCm: z.number().positive().optional(),
  distanceSemantics: z.enum(["optical_path", "subject_to_mirror"]).optional(),
  isMirrorSelfie: z.boolean().optional(),
});

const AnchorOriginSchema = z.enum(["measured", "default"]).optional();
const CalibrationInputSchema = z.object({
  photo: z.object({
    imageWidth: z.number().positive(),
    imageHeight: z.number().positive(),
  }),
  anchors: z.object({
    headTopY: z.number().optional(),
    footBottomY: z.number().optional(),
    shoulderY: z.number().optional(),
    hipY: z.number().optional(),
    waistY: z.number().optional(),
    shoulderLeftX: z.number().optional(),
    shoulderRightX: z.number().optional(),
  }),
  photoMode: z.enum(["full_body", "half_body"]).optional(),
  anchorSources: z
    .object({
      headTopY: AnchorOriginSchema,
      footBottomY: AnchorOriginSchema,
      shoulderY: AnchorOriginSchema,
      hipY: AnchorOriginSchema,
      waistY: AnchorOriginSchema,
      shoulderLeftX: AnchorOriginSchema,
      shoulderRightX: AnchorOriginSchema,
    })
    .optional(),
  body: z.object({
    heightCm: z.number().positive().optional(),
    shoulderCm: z.number().positive().optional(),
    chestCm: z.number().positive().optional(),
    waistCm: z.number().positive().optional(),
    torsoLengthCm: z.number().positive().optional(),
    shoulderToWaistCm: z.number().positive().optional(),
    shoulderToHipCm: z.number().positive().optional(),
  }),
  garment: z.object({ ...GarmentMetrics, ...GarmentDetails }),
  camera: CameraInputSchema.optional(),
});

const OutfitItemMeasurementsSchema = z.object({
  lengthCm: z.number().positive().optional(),
  shoulderWidthCm: z.number().positive().optional(),
  chestCm: z.number().positive().optional(),
  sleeveLengthCm: z.number().positive().optional(),
});

const OutfitItemPlacementSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  widthRatio: z.number().positive().optional(),
  heightRatio: z.number().positive().optional(),
});

const OutfitItemInputSchema = z.object({
  slot: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  assetId: z.string().min(1).optional(),
  measurements: OutfitItemMeasurementsSchema.optional(),
  placement: OutfitItemPlacementSchema.optional(),
  sleeveLengthCm: z.number().positive().optional(),
  fit: z.string().optional(),
  fabric: z.string().optional(),
  layout: z
    .object({
      centerX: z.number().min(0).max(1),
      topY: z.number(),
      widthRatio: z.number().positive(),
      heightRatio: z.number().positive(),
    })
    .optional(),
});

const GenerateInput = PreviewBatchInput.extend({
  visualGuideMode: VisualGuideMode.optional(),
  visualGuideAssetId: z.string().min(1).optional(),
  scene: z.enum(["apparel", "hair", "outfit"]),
  subjectAssetId: z.string().min(1),
  category: z.string().trim().min(1).optional(),
  purchaseId: z.string().min(1).optional(),
  referenceAssetIds: z.array(z.string().min(1)).max(16).default([]),
  compositeAssetId: z.string().min(1).optional(),
  hasCompositeBase: z.boolean().optional(),
  itemNames: z.array(z.string().min(1)).max(16).default([]),
  itemCategories: z.array(z.string().min(1)).max(16).default([]),
  outfitItems: z.array(OutfitItemInputSchema).max(16).default([]),
  title: z.string().optional(),
  brand: z.string().optional(),
  sizeLabel: z.string().optional(),
  sizeChart: z.array(SizeChartInputRow).max(10).default([]),
  notes: z.string().optional(),
  proportion: ProportionResultSchema.optional(),
  calibration: CalibrationInputSchema.optional(),
  quality: ImageQualitySchema.optional(),
  complexity: ImageComplexitySchema.optional(),
  effectiveHeightCm: z.number().positive().optional(),
  referenceRoles: z.array(ReferenceRoleSchema).max(36).optional(),
  item: GarmentInputSchema.optional(),
  garment: GarmentInputSchema.optional(),
  width: z.number().int().positive().max(4096).optional(),
  height: z.number().int().positive().max(4096).optional(),
  forceRefresh: z.boolean().optional(),
});
export type GenerateSchema = typeof GenerateInput;

const EstimateInput = GenerateInput.extend({
  scene: z.enum(["apparel", "hair", "outfit"]).default("apparel"),
  subjectAssetId: z.string().min(1).optional(),
  referenceImageCount: z.number().int().min(0).max(20).optional(),
});

const PreviewStatus = z.object({
  configured: z.boolean(),
  provider: z.string().optional(),
  label: z.string().optional(),
  model: z.string().optional(),
  message: z.string().optional(),
  estimatedCostUsd: CostRangeSchema.optional(),
  estimatedCostCny: CostRangeSchema.optional(),
  usdToCny: z.number().positive().optional(),
  currencyDisplay: z.string().optional(),
  costBreakdown: CostBreakdownSchema.optional(),
  cacheHit: z.boolean().optional(),
  pricingNote: z.string().optional(),
});

const PreviewEstimate = PreviewBatchResult.extend({
  configured: z.boolean(),
  provider: z.string().optional(),
  label: z.string().optional(),
  model: z.string().optional(),
  message: z.string().optional(),
  resolution: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  cacheHit: z.boolean(),
  cacheKey: z.string().optional(),
  cachedAssetId: z.string().optional(),
  estimatedCostUsd: CostRangeSchema.optional(),
  estimatedCostCny: CostRangeSchema.optional(),
  usdToCny: z.number().positive().optional(),
  currencyDisplay: z.string().optional(),
  costBreakdown: CostBreakdownSchema.optional(),
  pricingNote: z.string().optional(),
  proportion: ProportionResultSchema.optional(),
  error: PreviewFailure.optional(),
});

export type PreviewQuote = z.infer<typeof PreviewEstimate>;

const JobView = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  status: z.enum(["pending", "running", "succeeded", "failed"]),
  payload: z.unknown().optional(),
  result: z.unknown().optional(),
  attempts: z.number().int().min(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const JobsResult = z.object({ jobs: z.array(JobView) });

type ReferenceEntry = z.infer<typeof ReferenceRoleSchema>;

function resolveReferences(
  input: z.infer<typeof GenerateInput>,
  purchase?: PurchaseRecord,
): ResolvedReference[] {
  const inferred: ReferenceEntry[] = [
    ...(purchase?.sizeAssetId
      ? [{ assetId: purchase.sizeAssetId, role: "history_tag" as const }]
      : []),
    ...(input.compositeAssetId
      ? [{ assetId: input.compositeAssetId, role: "composite_base" as const }]
      : []),
    ...input.outfitItems.flatMap(({ assetId, slot, title }) =>
      assetId ? [{ assetId, role: "outfit_item" as const, slot, label: title }] : [],
    ),
    ...input.referenceAssetIds.map(
      (assetId): ReferenceEntry => ({
        assetId,
        role: input.scene === "outfit" ? "outfit_item" : "garment",
      }),
    ),
  ];
  const ordered = new Map<string, ReferenceEntry>();
  ordered.set(input.subjectAssetId, {
    ...input.referenceRoles?.find((entry) => entry.assetId === input.subjectAssetId),
    assetId: input.subjectAssetId,
    role: "subject",
  });
  for (const entry of input.referenceRoles ?? inferred) {
    if (entry.role !== "subject" && !ordered.has(entry.assetId)) ordered.set(entry.assetId, entry);
  }
  return Array.from(ordered.values(), (entry, index) => ({ ...entry, index: index + 1 }));
}

function resolveProportion(
  input: {
    readonly proportion?: PreviewProportionSpec;
    readonly calibration?: z.infer<typeof CalibrationInputSchema>;
    readonly effectiveHeightCm?: number;
    readonly category?: string;
  },
  profile: ProfileView,
): PreviewProportionSpec | undefined {
  if (input.proportion) return input.proportion;
  if (!input.calibration) {
    return undefined;
  }
  const heightCm =
    input.calibration.body.heightCm ?? profile.body?.heightCm ?? input.effectiveHeightCm;
  if (heightCm === undefined) {
    throw new Error("preview_calibration_height_missing");
  }
  const calibrationInput: ProportionInput = {
    photo: input.calibration.photo,
    anchors: input.calibration.anchors,
    photoMode: input.calibration.photoMode,
    anchorSources: input.calibration.anchorSources,
    body: {
      heightCm,
      shoulderCm: input.calibration.body.shoulderCm ?? profile.body?.shoulderWidthCm,
      chestCm: input.calibration.body.chestCm ?? profile.body?.chestCm,
      waistCm: input.calibration.body.waistCm ?? profile.body?.waistCm,
      torsoLengthCm: input.calibration.body.torsoLengthCm,
      shoulderToWaistCm: input.calibration.body.shoulderToWaistCm,
      shoulderToHipCm: input.calibration.body.shoulderToHipCm,
    },
    garment: { ...input.calibration.garment, category: input.category },
    ...(input.calibration.camera ? { camera: input.calibration.camera } : {}),
  };
  const calibrated = calibrateGarmentProportion(calibrationInput);
  return {
    ...calibrated,
    garmentLengthCm: input.calibration.garment.garmentLengthCm,
    ...(input.calibration.garment.sleeveLengthCm !== undefined
      ? { sleeveLengthCm: input.calibration.garment.sleeveLengthCm }
      : {}),
  };
}

interface PreparedPreviewContext {
  readonly request: ImageRequest;
  readonly resolution: ReturnType<typeof resolveResolution>;
  readonly quality?: string;
  readonly proportion?: PreviewProportionSpec;
  readonly cacheKey: string;
  readonly specJson: string;
  readonly legacyCacheKey?: string;
  readonly variantIndex: number;
  readonly specLabel?: string;
  readonly warning?: string;
}

function resolveExecution(
  generator: ImageGenerator,
  input?: Pick<
    z.infer<typeof GenerateInput>,
    "scene" | "width" | "height" | "quality" | "complexity" | "calibration" | "proportion"
  >,
) {
  const calibrationPhoto = input?.proportion ? undefined : input?.calibration?.photo;
  const source =
    input?.width && input.height
      ? { width: input.width, height: input.height }
      : calibrationPhoto
        ? { width: calibrationPhoto.imageWidth, height: calibrationPhoto.imageHeight }
        : undefined;
  return resolveImageExecution(
    generator,
    source,
    input?.quality,
    input?.complexity,
    input?.scene === "apparel" ? defaultApparelComplexity(generator.model) : undefined,
  );
}

async function loadPreviewContext(
  input: z.infer<typeof GenerateInput>,
  ctx: Ctx,
  assets: AssetStore,
  generator: ImageGenerator,
) {
  const profile = (await ctx.call("profile.get", {})) as ProfileView;
  let purchase: PurchaseRecord | undefined;
  if (input.purchaseId) {
    const history = (await ctx.call("history.list", {})) as HistoryView;
    purchase = history.purchases.find((record) => record.id === input.purchaseId);
    if (!purchase) throw new ImageGenerationError("preview_purchase_not_found", undefined, false);
  }

  const resolvedReferences = resolveReferences(input, purchase);
  checkReferenceLimit(generator, resolvedReferences.length);

  const references: ImageRef[] = [];
  const referenceFingerprints = [];
  for (const ref of resolvedReferences) {
    const asset = await assets.get(ref.assetId);
    if (!asset) throw new ImageGenerationError("preview_asset_not_found", undefined, false);
    const mime = asset.info.mime;
    const kind =
      ref.role === "subject"
        ? "user_photo"
        : ref.role === "garment" || ref.role === "outfit_item"
          ? "product"
          : "reference";
    references.push({
      id: ref.assetId,
      kind,
      uri: `data:${mime};base64,${Buffer.from(asset.bytes).toString("base64")}`,
    });
    referenceFingerprints.push({
      role: ref.role,
      mime,
      contentSha256: computeBytesSha256(asset.bytes),
    });
  }

  return { profile, purchase, resolvedReferences, references, referenceFingerprints };
}

type GenerateArgs = z.infer<typeof GenerateInput>;
type Garment = z.infer<typeof GarmentInputSchema>;

function defaultGuideMode(
  calibrated: boolean,
  referenceCount: number,
  maxReferences?: number,
): VisualGuideMode {
  return calibrated &&
    referenceCount >= 2 &&
    maxReferences !== undefined &&
    referenceCount < maxReferences
    ? "auto_server"
    : "off";
}

function collectWarnings(
  batch: readonly string[] | undefined,
  entries: readonly (PreparedPreviewContext | undefined)[],
  ...extra: readonly (string | undefined)[]
) {
  const warnings = [
    ...new Set([...(batch ?? []), ...entries.map((entry) => entry?.warning), ...extra]),
  ].filter((warning): warning is string => warning !== undefined);
  return warnings.length ? warnings : undefined;
}

// Studio can send its calibrated overlay without the original calibration anchors.
function projectComparedProportion(
  base: PreviewProportionSpec,
  original: Garment,
  compared: Garment,
  framing: { readonly width?: number; readonly height?: number },
): PreviewProportionSpec {
  const magnification = base.cameraPerspective?.frontPlaneMagnification ?? 1;
  const originalLength =
    original.garmentLengthCm ??
    (framing.height
      ? (base.overlayHeightRatio * framing.height) / (base.pxPerCmY * magnification)
      : undefined);
  const garmentLengthCm = compared.garmentLengthCm;
  const originalShoulder = original.garmentShoulderCm;
  const shoulder = compared.garmentShoulderCm;
  const widthCm = (garment: Garment) =>
    Math.max(garment.garmentShoulderCm ?? 0, (garment.garmentChestCm ?? 0) / 2);
  const originalWidth = widthCm(original);
  const comparedWidth = widthCm(compared);
  const width =
    originalWidth > 0
      ? (originalWidth * base.pxPerCmX * magnification) / base.overlayWidthRatio
      : framing.width;
  const height = originalLength
    ? (originalLength * base.pxPerCmY * magnification) / base.overlayHeightRatio
    : framing.height;
  if (
    (garmentLengthCm !== originalLength && (!height || originalLength === undefined)) ||
    (comparedWidth !== originalWidth && !width)
  ) {
    throw new ImageGenerationError("preview_compare_calibration_missing", undefined, false);
  }
  const round = (value: number) => Number(value.toFixed(6));
  const overlayHeightRatio =
    height && garmentLengthCm !== undefined
      ? round((garmentLengthCm * base.pxPerCmY * magnification) / height)
      : base.overlayHeightRatio;
  const overlayWidthRatio =
    width && comparedWidth > 0
      ? round((comparedWidth * base.pxPerCmX * magnification) / width)
      : base.overlayWidthRatio;
  const shoulderWidthRatio =
    shoulder !== originalShoulder && shoulder !== undefined && width
      ? round((shoulder * base.pxPerCmX) / width)
      : base.shoulderWidthRatio;
  const delta =
    garmentLengthCm !== undefined && originalLength !== undefined
      ? garmentLengthCm - originalLength
      : 0;
  const hemOffsetFromWaistCm = Number((base.hemOffsetFromWaistCm + delta).toFixed(1));
  const hemOffsetFromHipCm = Number((base.hemOffsetFromHipCm + delta).toFixed(1));
  const { centerX, topY } = base.anchor;
  const anchor = {
    centerX,
    topY,
    bottomY: round(topY + overlayHeightRatio),
    leftX: round(centerX - overlayWidthRatio / 2),
    rightX: round(centerX + overlayWidthRatio / 2),
  };
  const warnings = base.warnings.filter(
    (warning) =>
      !warning.startsWith("garment_hem_out_of_frame") &&
      !warning.startsWith("garment_width_out_of_frame") &&
      !warning.startsWith("garment_chest_smaller_than_body") &&
      !warning.startsWith("garment_shoulder_narrower_than_body") &&
      !warning.startsWith("garment_length_extreme") &&
      !warning.startsWith("garment_sleeve_length_extreme"),
  );
  if (anchor.bottomY > 1) warnings.push("garment_hem_out_of_frame: 预测衣摆超出照片下边缘");
  if (anchor.leftX < 0 || anchor.rightX > 1) {
    warnings.push("garment_width_out_of_frame: 预测衣宽超出照片左右边缘");
  }
  return {
    ...base,
    anchor,
    overlayHeightRatio,
    overlayWidthRatio,
    shoulderWidthRatio,
    hemOffsetFromWaistCm,
    hemOffsetFromHipCm,
    hemZone: classifyHemZone(hemOffsetFromWaistCm, hemOffsetFromHipCm),
    hemPlacementDescription:
      delta === 0
        ? base.hemPlacementDescription
        : `相对腰线 ${hemOffsetFromWaistCm}cm，相对臀线 ${hemOffsetFromHipCm}cm`,
    garmentLengthCm,
    sleeveLengthCm: compared.sleeveLengthCm,
    warnings,
  };
}

async function preparePreviewContext(
  input: GenerateArgs,
  context: Awaited<ReturnType<typeof loadPreviewContext>>,
  generator: ImageGenerator,
  variantIndex: number,
  preferenceHint: string | undefined,
  assets: AssetStore,
  evaluator?: FitEvaluatorPort,
): Promise<PreparedPreviewContext> {
  const { profile, purchase, resolvedReferences, references, referenceFingerprints } = context;
  let proportion = resolveProportion(input, profile);
  let garment = {
    ...(!input.proportion ? input.calibration?.garment : undefined),
    ...input.item,
    ...input.garment,
    ...(proportion?.garmentLengthCm === undefined
      ? {}
      : { garmentLengthCm: proportion.garmentLengthCm }),
    ...(proportion?.sleeveLengthCm === undefined
      ? {}
      : { sleeveLengthCm: proportion.sleeveLengthCm }),
  };
  const comparing =
    input.scene === "apparel" && input.candidateCount === 2 && input.abMode === "compare_spec";
  const overrides = comparing && variantIndex === 1 ? input.compareGarment : undefined;
  let clientGuideSpecMismatch = false;
  if (overrides) {
    const original = { ...input.calibration?.garment, ...garment };
    garment = { ...original, ...overrides };
    clientGuideSpecMismatch =
      input.visualGuideMode === "client_composite" &&
      (["garmentLengthCm", "garmentShoulderCm", "garmentChestCm", "sleeveLengthCm"] as const).some(
        (key) => garment[key] !== original[key],
      );
    const { garmentLengthCm, garmentShoulderCm, garmentChestCm } = garment;
    if (input.calibration && garmentLengthCm && garmentShoulderCm && garmentChestCm) {
      proportion = resolveProportion(
        {
          ...input,
          proportion: undefined,
          calibration: {
            ...input.calibration,
            garment: { ...garment, garmentLengthCm, garmentShoulderCm, garmentChestCm },
          },
        },
        profile,
      );
    } else if (proportion) {
      proportion = projectComparedProportion(proportion, original, garment, input);
    } else if (
      input.width &&
      input.height &&
      garmentLengthCm &&
      garmentShoulderCm &&
      garmentChestCm &&
      (profile.body?.heightCm || input.effectiveHeightCm)
    ) {
      proportion = resolveProportion(
        {
          effectiveHeightCm: input.effectiveHeightCm,
          category: input.category,
          calibration: {
            photo: { imageWidth: input.width, imageHeight: input.height },
            anchors: {},
            body: {},
            garment: { ...garment, garmentLengthCm, garmentShoulderCm, garmentChestCm },
          },
        },
        profile,
      );
    }
  }
  if (proportion && overrides?.sleeveLengthCm !== undefined) {
    proportion = {
      ...proportion,
      estimatedDrapeTakeupCm: estimateDrapeTakeupCm({
        category: input.category,
        sleeveLengthCm: garment.sleeveLengthCm,
      }),
    };
  }
  const guide =
    input.scene === "apparel" && !clientGuideSpecMismatch
      ? await resolveVisualGuide({
          mode:
            input.visualGuideMode ??
            defaultGuideMode(
              Boolean(
                proportion &&
                  canGuideAnchor(proportion.anchor) &&
                  resolvedReferences.some(({ role }) => role === "garment"),
              ),
              references.length,
              generator.maxReferences,
            ),
          assetId: input.visualGuideAssetId,
          proportion,
          references,
          resolved: resolvedReferences,
          maxReferences: generator.maxReferences,
          assets,
          evaluator,
        })
      : {};
  const size = garment.selectedSize ?? input.sizeLabel ?? purchase?.sizeLabel;
  const specLabel = comparing
    ? [size, garment.garmentLengthCm === undefined ? undefined : `${garment.garmentLengthCm}cm`]
        .filter(Boolean)
        .join(" · ") || undefined
    : undefined;
  const outfitItems = input.outfitItems.map((item) => ({
    ...item,
    imageIndex: resolvedReferences.find(
      (ref) =>
        ref.assetId === item.assetId && (ref.role === "outfit_item" || ref.role === "garment"),
    )?.index,
  }));
  const prompt = buildPrompt(
    {
      ...input,
      outfitItems,
      purchase,
      proportion,
      garment,
      resolvedReferences: guide.resolvedGuide
        ? [...resolvedReferences, guide.resolvedGuide]
        : resolvedReferences,
      preferenceHint,
    },
    profile,
  );
  const { params, execution, resolution, quality } = resolveExecution(generator, input);
  const { estimatedDimensions: _estimatedDimensions, ...executedOptions } = execution;
  const cache = buildCandidateCacheKey(
    {
      providerId: generator.id,
      model: generator.model ?? "",
      providerConfiguration: generator.cacheConfiguration,
      promptSha256: computeBytesSha256(Buffer.from(prompt, "utf8")),
      preferenceHintSha256:
        preferenceHint && computeBytesSha256(Buffer.from(preferenceHint, "utf8")),
      visualGuideMode: guide.mode,
      references: guide.fingerprint
        ? [...referenceFingerprints, guide.fingerprint]
        : referenceFingerprints,
      execution: executedOptions,
      ...(!generator.resolveOptions
        ? { sourceWidth: params?.width, sourceHeight: params?.height }
        : {}),
    },
    variantIndex,
  );

  return {
    request: {
      prompt,
      references: guide.reference ? [...references, guide.reference] : references,
      params,
      execution,
      tier: 1,
    },
    resolution,
    quality,
    proportion,
    ...cache,
    variantIndex,
    specLabel,
    warning: clientGuideSpecMismatch ? "visual_guide_compare_spec_mismatch" : guide.warning,
  };
}

export interface PreviewModuleOptions {
  readonly pricingOverrides?: readonly PricingTierRule[];
  readonly usdToCny?: number;
  readonly scenesDir?: string;
}

function countPreUploadReferences(input?: z.infer<typeof EstimateInput>): number {
  if (!input) return 0;
  if (!input) {
    return 0;
  }
  if (input.referenceImageCount !== undefined) {
    return input.referenceImageCount;
  }
  const unique = new Set<string>();
  if (input.subjectAssetId) {
    unique.add(input.subjectAssetId);
  }
  if (input.compositeAssetId) {
    unique.add(input.compositeAssetId);
  }
  for (const item of input.outfitItems) {
    if (item.assetId) {
      unique.add(item.assetId);
    }
  }
  for (const ref of input.referenceRoles ?? []) unique.add(ref.assetId);
  for (const id of input.referenceAssetIds) {
    unique.add(id);
  }
  return unique.size;
}

export function createPreviewModule(options?: PreviewModuleOptions) {
  return defineModule({
    manifest,
    migrations: previewMigrations,
    register(registrar) {
      const assetStore = registrar.ports.get<AssetStore>("AssetStore");
      if (!assetStore) {
        throw new Error("preview_asset_store_missing");
      }
      const assets = assetStore;
      const repository = registrar.repository;
      const runtime = registrar.ports.get<ProviderRuntime>("ProviderRuntime");
      const fixedGenerator = registrar.ports.get<ImageGenerator>("ImageGenerator");
      const jobStore = registrar.ports.get<JobStore>("JobStore");
      const currentGenerator = (): ImageGenerator | undefined =>
        runtime ? runtime.image() : fixedGenerator;

      registrar.capability(
        defineCapability({
          id: "preview.status",
          risk: "read",
          input: z
            .object({
              width: z.number().int().positive().max(4096).optional(),
              height: z.number().int().positive().max(4096).optional(),
              quality: z.string().min(1).optional(),
              referenceImageCount: z.number().int().min(0).max(20).optional(),
            })
            .optional(),
          output: PreviewStatus,
          handler: (input) => {
            const generator = currentGenerator();
            if (!generator) {
              return { configured: false, message: UNCONFIGURED_MESSAGE, cacheHit: false };
            }
            const cost = estimateGenerationCost({
              generator,
              width: input?.width,
              height: input?.height,
              quality: input?.quality,
              referenceImageCount: input?.referenceImageCount ?? 0,
              cacheHit: false,
              usdToCny: options?.usdToCny,
              overrides: options?.pricingOverrides,
            });
            return {
              configured: true,
              provider: generator.id,
              label: generator.label,
              model: generator.model,
              estimatedCostUsd: cost.estimatedCostUsd,
              estimatedCostCny: cost.estimatedCostCny,
              usdToCny: cost.usdToCny,
              currencyDisplay: cost.currencyDisplay,
              costBreakdown: cost.costBreakdown,
              cacheHit: false,
              pricingNote: cost.note,
            };
          },
        }),
      );

      const evaluator = registrar.ports.get<FitEvaluatorPort>("FitEvaluatorPort");
      registerFaceCapability(registrar, assets, evaluator);
      const getPreferenceHint = registerPreferenceCapabilities(registrar, evaluator);

      function preUploadGuideMode(input: z.infer<typeof EstimateInput> | undefined) {
        if (input?.scene !== "apparel") return "off";
        return (
          input.visualGuideMode ??
          defaultGuideMode(
            input.proportion ? canGuideAnchor(input.proportion.anchor) : Boolean(input.calibration),
            countPreUploadReferences(input),
            currentGenerator()?.maxReferences,
          )
        );
      }

      function preUploadGuideWarning(input: z.infer<typeof EstimateInput> | undefined) {
        if (!input || input.subjectAssetId) return;
        const mode = preUploadGuideMode(input);
        if (mode === "off") return;
        const max = currentGenerator()?.maxReferences;
        if (max !== undefined && countPreUploadReferences(input) >= max) {
          return "visual_guide_reference_limit";
        }
        if (mode === "auto_server" && !evaluator?.composeVisualGuide) {
          return "visual_guide_evaluator_unavailable";
        }
        if (mode === "client_composite" && !input.visualGuideAssetId) {
          return "visual_guide_asset_invalid";
        }
      }

      function preUploadReferenceCount(input: z.infer<typeof EstimateInput> | undefined) {
        return (
          countPreUploadReferences(input) +
          (preUploadGuideMode(input) !== "off" && !preUploadGuideWarning(input) ? 1 : 0)
        );
      }

      function loadBatch(input: GenerateArgs, ctx: Ctx, generator: ImageGenerator) {
        return Promise.all([
          loadPreviewContext(input, ctx, assets, generator),
          input.scene === "apparel"
            ? getPreferenceHint(input.category ?? input.itemCategories[0]).catch(() => undefined)
            : undefined,
        ]);
      }

      function quotePreview(
        generator: ImageGenerator,
        resolution: ReturnType<typeof resolveResolution>,
        quality: string | undefined,
        referenceImageCount: number,
        cacheHit: boolean,
      ) {
        return estimateGenerationCost({
          generator,
          ...resolution,
          quality,
          referenceImageCount,
          cacheHit,
          usdToCny: options?.usdToCny,
          overrides: options?.pricingOverrides,
        });
      }

      registrar.capability(
        defineCapability({
          id: "preview.estimate",
          risk: "read",
          input: EstimateInput.optional(),
          output: PreviewEstimate,
          handler: async (input, ctx) => {
            const generator = currentGenerator();
            if (!generator) {
              return {
                ...estimateBatch(),
                configured: false,
                message: UNCONFIGURED_MESSAGE,
                resolution: resolveResolution(input?.width, input?.height),
                cacheHit: false,
              };
            }

            const provider = {
              provider: generator.id,
              label: generator.label,
              model: generator.model,
            };
            const { resolution, quality } = resolveExecution(generator, input);

            try {
              const fullInput = input?.subjectAssetId
                ? { ...input, subjectAssetId: input.subjectAssetId }
                : undefined;
              const loaded = fullInput && (await loadBatch(fullInput, ctx, generator));
              const {
                successes: entries,
                warnings,
                failure,
              } = await settleCandidates(
                input?.candidateCount ?? 1,
                async (variantIndex) => {
                  const prepared =
                    loaded && fullInput
                      ? await preparePreviewContext(
                          fullInput,
                          loaded[0],
                          generator,
                          variantIndex,
                          loaded[1],
                          assets,
                          evaluator,
                        )
                      : undefined;
                  const cached =
                    prepared && !input?.forceRefresh
                      ? await peekCacheHit(
                          repository,
                          assets,
                          prepared.cacheKey,
                          prepared.legacyCacheKey,
                        )
                      : undefined;
                  return {
                    variantIndex,
                    prepared,
                    cached,
                    quote: quotePreview(
                      generator,
                      prepared?.resolution ?? resolution,
                      prepared?.quality ?? quality,
                      prepared
                        ? (prepared.request.references?.length ?? 0)
                        : preUploadReferenceCount(input),
                      cached?.hit ?? false,
                    ),
                  };
                },
                "估价",
              );
              const [first, ...rest] = entries;
              if (!first) throw failure;
              const a = entries.find(({ variantIndex }) => variantIndex === 0);
              const cost = combineQuotes(
                first.quote,
                rest.map(({ quote }) => quote),
              );
              const estimateWarnings = collectWarnings(
                warnings,
                entries.map(({ prepared }) => prepared),
                preUploadGuideWarning(input),
              );
              return {
                ...estimateBatch(
                  entries.flatMap(({ prepared, cached }) =>
                    prepared && cached?.asset
                      ? [
                          toCandidate(prepared.variantIndex, cached.asset, true, {
                            specLabel: prepared.specLabel,
                            proportion: prepared.proportion,
                          }),
                        ]
                      : [],
                  ),
                ),
                configured: true,
                ...provider,
                warnings: estimateWarnings,
                resolution: cost.resolution,
                cacheHit: !warnings && entries.every(({ cached }) => cached?.hit),
                cacheKey: a?.prepared?.cacheKey,
                cachedAssetId: a?.cached?.assetId,
                estimatedCostUsd: cost.estimatedCostUsd,
                estimatedCostCny: cost.estimatedCostCny,
                usdToCny: cost.usdToCny,
                currencyDisplay: cost.currencyDisplay,
                costBreakdown: cost.costBreakdown,
                pricingNote: cost.note,
                proportion: a?.prepared?.proportion ?? input?.proportion,
              };
            } catch (error) {
              if (!(error instanceof ImageGenerationError)) throw error;
              return {
                ...estimateBatch(),
                configured: true,
                ...provider,
                resolution,
                cacheHit: false,
                message: error.message,
                error: failureDetails(error),
              };
            }
          },
        }),
      );

      const pending = new Map<string, ReturnType<typeof findOrGenerate>>();
      async function findOrGenerate(
        prepared: PreparedPreviewContext,
        generator: ImageGenerator,
        nowIso: string,
        refresh: boolean | undefined,
      ) {
        const cached =
          !refresh &&
          (await lookupValidCache(
            repository,
            assets,
            prepared.cacheKey,
            nowIso,
            prepared.legacyCacheKey,
          ));
        if (cached) {
          return {
            asset: { id: cached.asset_id, url: cached.url, mime: cached.mime },
            cached: true,
          };
        }
        const [image] = await generator.generate(prepared.request);
        if (!image) throw new ImageGenerationError("image_generation_empty", undefined, true);

        const asset = await assets.put(Buffer.from(image.base64, "base64"), image.mime);
        await saveCacheEntry(repository, {
          cache_key: prepared.cacheKey,
          spec_json: prepared.specJson,
          provider: generator.id,
          model: generator.model ?? "",
          asset_id: asset.id,
          url: asset.url,
          mime: asset.mime,
          label: generator.label,
          prompt: "",
          created_at: nowIso,
          last_hit_at: nowIso,
        });
        return { asset, cached: false };
      }

      const execute = async (
        input: GenerateArgs,
        ctx: Ctx,
      ): Promise<z.infer<typeof PreviewGenerateResult>> => {
        const generator = currentGenerator();
        const isDual = input.candidateCount === 2;
        if (!generator) {
          return {
            ...(isDual && estimateBatch()),
            status: "unconfigured",
            message: UNCONFIGURED_MESSAGE,
          };
        }

        const loaded = loadBatch(input, ctx, generator);
        const nowIso = ctx.now().toISOString();
        const { successes, warnings, failure } = await settleCandidates(
          input.candidateCount,
          async (index) => {
            const [context, preferenceHint] = await loaded;
            const prepared = await preparePreviewContext(
              input,
              context,
              generator,
              index,
              preferenceHint,
              assets,
              evaluator,
            );
            const result = await coalesceCandidate(
              pending,
              prepared.cacheKey,
              input.forceRefresh,
              () => findOrGenerate(prepared, generator, nowIso, input.forceRefresh),
            );
            return {
              prepared,
              candidate: toCandidate(index, result.asset, result.cached, {
                specLabel: prepared.specLabel,
                proportion: prepared.proportion,
              }),
            };
          },
        );
        if (successes.length === 0) {
          const known = failure instanceof ImageGenerationError;
          return {
            status: "failed",
            message: known ? failure.message : "image_generation_failed",
            error: known
              ? failureDetails(failure)
              : { code: "image_generation_failed", retryable: false },
            ...(isDual && { ...estimateBatch(), warnings }),
          };
        }
        const a = successes.find(({ candidate }) => candidate.variantIndex === 0);
        const [context] = await loaded;
        const evaluated = await scoreBatch(
          successes.map(({ candidate }) => candidate),
          input.scene,
          input.subjectAssetId,
          assets,
          evaluator,
          {
            anchors: input.calibration?.anchors,
            garmentAssetId: context.resolvedReferences.find(({ role }) => role === "garment")
              ?.assetId,
          },
        );
        return {
          ...evaluated,
          status: "succeeded",
          assetId: a?.candidate.assetId,
          url: a?.candidate.url,
          mime: a?.candidate.mime,
          provider: generator.id,
          label: generator.label,
          prompt: a?.prepared.request.prompt,
          cached: a?.candidate.cached,
          cacheKey: a?.prepared.cacheKey,
          proportion: a?.candidate.proportion,
          warnings: collectWarnings(
            warnings,
            successes.map(({ prepared }) => prepared),
            ...(evaluated.warnings ?? []),
          ),
        };
      };

      registrar.capability(
        defineCapability({
          id: "preview.generate",
          risk: "side_effect",
          input: GenerateInput,
          output: PreviewGenerateResult,
          handler: async (input, ctx) => {
            let jobId: string | undefined;
            if (jobStore) {
              try {
                const record = await jobStore.create("preview.generate", {
                  scene: input.scene,
                  forceRefresh: input.forceRefresh,
                  candidateCount: input.candidateCount,
                });
                jobId = record.id;
                await jobStore.update(jobId, { status: "running" });
              } catch {
                jobId = undefined;
              }
            }

            const result = await execute(input, ctx);

            if (jobId && jobStore) {
              const { prompt: _prompt, ...jobResult } =
                result.status === "succeeded" ? result : { ...result, prompt: undefined };
              await jobStore
                .update(jobId, {
                  status: result.status === "failed" ? "failed" : "succeeded",
                  result: jobResult,
                })
                .catch(() => undefined);
            }
            return result;
          },
        }),
      );

      const scenes = createSceneRegistry(options?.scenesDir, repository);
      registerSceneCapability(registrar, scenes);
      const currentLlm = () =>
        runtime?.llm ? runtime.llm() : registrar.ports.get<LLMProvider>("LLMProvider");
      const poseDeps = { assets, currentGenerator, currentLlm, options, scenes, evaluator };
      registerPoseCapabilities(registrar, poseDeps);
      registerLookCapabilities(registrar, GenerateInput, poseDeps);
      registerMotionCapabilities(registrar, {
        assets,
        jobs: jobStore,
        generator: registrar.ports.get<VideoGenPort>("VideoGenPort"),
      });

      registrar.capability(
        defineCapability({
          id: "preview.jobs",
          risk: "read",
          input: z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
          output: JobsResult,
          handler: async (input) => {
            if (!jobStore) {
              return { jobs: [] };
            }
            return {
              jobs: [
                ...(await jobStore.list({
                  kind: "preview.generate",
                  limit: input?.limit ?? 20,
                })),
              ],
            };
          },
        }),
      );
    },
  });
}

export * from "./cache";
export * from "./pricing";
export * from "./prompts";

export default createPreviewModule();
