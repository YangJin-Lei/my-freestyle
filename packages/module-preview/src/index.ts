import { calibrateGarmentProportion, type ProportionInput } from "@freestyle/fit-kit";
import {
  type AssetStore,
  type Ctx,
  defineCapability,
  defineModule,
  type HistoryView,
  type ImageExecutionOptions,
  ImageGenerationError,
  type ImageGenerator,
  type ImageParams,
  type ImageRef,
  type ImageRequest,
  type JobStore,
  ModuleManifest,
  type ProfileView,
  type ProviderRuntime,
  type PurchaseRecord,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import {
  buildPreviewCacheKey,
  computeBytesSha256,
  lookupValidCache,
  peekCacheHit,
  previewMigrations,
  saveCacheEntry,
} from "./cache";
import { estimateGenerationCost, type PricingTierRule, resolveResolution } from "./pricing";
import { buildPrompt, type PreviewProportionSpec, type ResolvedReference } from "./prompts";

const manifest = ModuleManifest.parse(rawManifest);

const SizeChartInputRow = z.object({
  label: z.string().min(1),
  measurements: z.record(z.string(), z.number().positive()),
});

const ImageQualitySchema = z.enum(["low", "medium", "high", "x-high", "max"]);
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

const ProportionAnchorBoxSchema = z.object({
  centerX: z.number(),
  topY: z.number(),
  bottomY: z.number(),
  leftX: z.number(),
  rightX: z.number(),
});

const CameraInputSchema = z.object({
  focalLength35mm: z.number().positive().optional(),
  distancePreset: z.enum(["close_mirror", "standard", "far_telephoto"]).optional(),
  distanceCm: z.number().positive().optional(),
  distanceSemantics: z.enum(["optical_path", "subject_to_mirror"]).optional(),
  isMirrorSelfie: z.boolean().optional(),
});

const CameraPerspectiveSchema = z.object({
  source: z.enum(["user_manual", "exif", "user_preset", "inferred"]),
  focalLength35mm: z.number().positive().optional(),
  distanceInputCm: z.number().positive().optional(),
  estimatedDistanceCm: z.number().positive().optional(),
  distanceSemantics: z
    .enum(["optical_path", "subject_to_mirror", "exif_pinhole_proxy", "preset_optical"])
    .optional(),
  distanceCategory: z.enum(["close", "medium", "far"]),
  pitchAngle: z.enum(["top_down", "eye_level", "low_angle"]),
  pitchScaleRatio: z.number().positive().optional(),
  frontPlaneMagnification: z.number().positive(),
  torsoLocalScaleUsed: z.boolean(),
  promptCue: z.string().min(1),
});

const ProportionResultSchema = z.object({
  mode: z.enum(["full_body", "half_body_torso", "half_body_shoulder", "upper_body_head_shoulder"]),
  confidence: z.enum(["high", "medium", "low"]),
  confidenceScore: z.number().min(0).max(1),
  pxPerCmY: z.number().positive(),
  pxPerCmX: z.number().positive(),
  aspectScaleRatio: z.number().positive(),
  overlayHeightRatio: z.number().positive(),
  overlayWidthRatio: z.number().positive(),
  shoulderWidthRatio: z.number().positive(),
  anchor: ProportionAnchorBoxSchema,
  hemOffsetFromWaistCm: z.number(),
  hemOffsetFromHipCm: z.number(),
  hemZone: z.enum(["cropped", "short", "regular", "long_hip", "coat"]).optional(),
  hemPlacementDescription: z.string().min(1),
  estimatedWaistY: z.number(),
  estimatedHipY: z.number(),
  cameraPerspective: CameraPerspectiveSchema.optional(),
  warnings: z.array(z.string()).readonly(),
  garmentLengthCm: z.number().positive().optional(),
  sleeveLengthCm: z.number().positive().optional(),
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

const GenerateInput = z.object({
  scene: z.enum(["apparel", "hair", "outfit"]),
  subjectAssetId: z.string().min(1),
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
  effectiveHeightCm: z.number().positive().optional(),
  referenceRoles: z.array(ReferenceRoleSchema).max(36).optional(),
  item: GarmentInputSchema.optional(),
  garment: GarmentInputSchema.optional(),
  width: z.number().int().positive().max(4096).optional(),
  height: z.number().int().positive().max(4096).optional(),
  forceRefresh: z.boolean().optional(),
});

const EstimateInput = GenerateInput.extend({
  scene: z.enum(["apparel", "hair", "outfit"]).default("apparel"),
  subjectAssetId: z.string().min(1).optional(),
  referenceImageCount: z.number().int().min(0).max(20).optional(),
});

const PreviewFailure = z.object({
  code: z.string(),
  status: z.number().int().optional(),
  retryable: z.boolean(),
  maxReferences: z.number().int().optional(),
  actualReferences: z.number().int().optional(),
});

const CostRangeSchema = z.object({
  min: z.number().min(0),
  max: z.number().min(0),
});

const CostBreakdownSchema = z.object({
  referenceImageCount: z.number().int().min(0),
  outputUsd: CostRangeSchema,
  inputImagesUsd: CostRangeSchema,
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

const PreviewEstimate = z.object({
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

const PreviewResult = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("succeeded"),
    assetId: z.string().min(1),
    url: z.string().min(1),
    mime: z.string().min(1),
    provider: z.string().min(1),
    label: z.string().optional(),
    prompt: z.string().min(1),
    cached: z.boolean().optional(),
    cacheKey: z.string().optional(),
  }),
  z.object({
    status: z.literal("unconfigured"),
    message: z.string().min(1),
  }),
  z.object({
    status: z.literal("failed"),
    message: z.string().min(1),
    error: PreviewFailure.optional(),
  }),
]);

const UNCONFIGURED_MESSAGE =
  "未配置生图服务：在「设置」中填写生图 API Key，或配置 config.toml / 环境变量。";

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

class ReferenceLimitError extends ImageGenerationError {
  constructor(
    readonly maxReferences: number,
    readonly actualReferences: number,
  ) {
    super(
      "reference_limit_exceeded",
      undefined,
      false,
      `该生图模型最多支持 ${maxReferences} 张参考图，本次去重后共有 ${actualReferences} 张。`,
    );
  }
}

function failureDetails(error: ImageGenerationError): z.infer<typeof PreviewFailure> {
  return {
    code: error.code,
    status: error.status,
    retryable: error.retryable,
    ...(error instanceof ReferenceLimitError
      ? {
          maxReferences: error.maxReferences,
          actualReferences: error.actualReferences,
        }
      : {}),
  };
}

function resolveProportion(
  input: {
    readonly proportion?: PreviewProportionSpec;
    readonly calibration?: z.infer<typeof CalibrationInputSchema>;
    readonly effectiveHeightCm?: number;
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
    garment: input.calibration.garment,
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
}

function resolveExecution(
  generator: ImageGenerator,
  input?: Pick<
    z.infer<typeof GenerateInput>,
    "width" | "height" | "quality" | "calibration" | "proportion"
  >,
) {
  const calibrationPhoto = input?.proportion ? undefined : input?.calibration?.photo;
  const source =
    input?.width && input.height
      ? { width: input.width, height: input.height }
      : calibrationPhoto
        ? { width: calibrationPhoto.imageWidth, height: calibrationPhoto.imageHeight }
        : undefined;
  const params: ImageParams | undefined =
    source || input?.quality
      ? { ...source, ...(input?.quality ? { extra: { quality: input.quality } } : {}) }
      : undefined;
  const execution: ImageExecutionOptions = generator.resolveOptions
    ? generator.resolveOptions(params)
    : { quality: input?.quality };
  const pixels = /^(\d+)x(\d+)$/i.exec(execution.size ?? "");
  const aspect = /^(\d+):(\d+)$/.exec(execution.aspectRatio ?? "");
  const res = /^(\d+(?:\.\d+)?)K$/i.exec(execution.resolution ?? "");
  let resolution = resolveResolution(source?.width, source?.height);
  if (execution.estimatedDimensions) {
    resolution = execution.estimatedDimensions;
  } else if (pixels) {
    resolution = resolveResolution(Number(pixels[1]), Number(pixels[2]));
  } else if (aspect) {
    // Ratio-based providers choose their own aligned raster dimensions.
    const w = Number(aspect[1]);
    const h = Number(aspect[2]);
    const longEdge = res ? Number(res[1]) * 1024 : 1024;
    resolution = resolveResolution(
      (w / Math.max(w, h)) * longEdge,
      (h / Math.max(w, h)) * longEdge,
    );
  }
  return {
    params,
    execution,
    resolution,
    quality: execution.quality === "xhigh" ? "x-high" : execution.quality,
  };
}

async function preparePreviewContext(
  input: z.infer<typeof GenerateInput>,
  ctx: Ctx,
  assets: AssetStore,
  generator: ImageGenerator,
): Promise<PreparedPreviewContext> {
  const profile = (await ctx.call("profile.get", {})) as ProfileView;
  let purchase: PurchaseRecord | undefined;
  if (input.purchaseId) {
    const history = (await ctx.call("history.list", {})) as HistoryView;
    purchase = history.purchases.find((record) => record.id === input.purchaseId);
    if (!purchase) throw new ImageGenerationError("preview_purchase_not_found", undefined, false);
  }

  const resolvedReferences = resolveReferences(input, purchase);
  if (
    generator.maxReferences !== undefined &&
    resolvedReferences.length > generator.maxReferences
  ) {
    throw new ReferenceLimitError(generator.maxReferences, resolvedReferences.length);
  }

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

  const proportion = resolveProportion(input, profile);
  const garment = {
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
      resolvedReferences,
    },
    profile,
  );
  const { params, execution, resolution, quality } = resolveExecution(generator, input);
  const { estimatedDimensions: _estimatedDimensions, ...executedOptions } = execution;
  const { cacheKey, specJson } = buildPreviewCacheKey({
    providerId: generator.id,
    model: generator.model ?? "",
    providerConfiguration: generator.cacheConfiguration,
    promptSha256: computeBytesSha256(Buffer.from(prompt, "utf8")),
    references: referenceFingerprints,
    execution: executedOptions,
    ...(!generator.resolveOptions
      ? { sourceWidth: params?.width, sourceHeight: params?.height }
      : {}),
  });

  return {
    request: { prompt, references, params, execution, tier: 1 },
    resolution,
    quality,
    proportion,
    cacheKey,
    specJson,
  };
}

export interface PreviewModuleOptions {
  readonly pricingOverrides?: readonly PricingTierRule[];
  readonly usdToCny?: number;
}

function countPreUploadReferences(input?: z.infer<typeof EstimateInput>): number {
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
      const assets = registrar.ports.get<AssetStore>("AssetStore");
      if (!assets) {
        throw new Error("preview_asset_store_missing");
      }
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
                configured: false,
                message: UNCONFIGURED_MESSAGE,
                resolution: resolveResolution(input?.width, input?.height),
                cacheHit: false,
              };
            }

            let cacheHit = false;
            let cacheKey: string | undefined;
            let cachedAssetId: string | undefined;
            let proportion: PreviewProportionSpec | undefined = input?.proportion;
            let referenceImageCount = countPreUploadReferences(input);
            let { resolution, quality } = resolveExecution(generator, input);

            if (input?.subjectAssetId) {
              let prepared: PreparedPreviewContext;
              try {
                prepared = await preparePreviewContext(
                  { ...input, subjectAssetId: input.subjectAssetId },
                  ctx,
                  assets,
                  generator,
                );
              } catch (error) {
                if (!(error instanceof ImageGenerationError)) throw error;
                return {
                  configured: true,
                  provider: generator.id,
                  model: generator.model,
                  resolution,
                  cacheHit: false,
                  message: error.message,
                  error: failureDetails(error),
                };
              }
              cacheKey = prepared.cacheKey;
              proportion = prepared.proportion;
              resolution = prepared.resolution;
              quality = prepared.quality;
              referenceImageCount = prepared.request.references?.length ?? 0;
              if (!input.forceRefresh) {
                const peeked = await peekCacheHit(repository, assets, prepared.cacheKey);
                cacheHit = peeked.hit;
                cachedAssetId = peeked.assetId;
              }
            }

            const cost = estimateGenerationCost({
              generator,
              width: resolution.width,
              height: resolution.height,
              quality,
              referenceImageCount,
              cacheHit,
              usdToCny: options?.usdToCny,
              overrides: options?.pricingOverrides,
            });

            return {
              configured: true,
              provider: generator.id,
              label: generator.label,
              model: generator.model,
              resolution: cost.resolution,
              cacheHit,
              cacheKey,
              cachedAssetId,
              estimatedCostUsd: cost.estimatedCostUsd,
              estimatedCostCny: cost.estimatedCostCny,
              usdToCny: cost.usdToCny,
              currencyDisplay: cost.currencyDisplay,
              costBreakdown: cost.costBreakdown,
              pricingNote: cost.note,
              proportion,
            };
          },
        }),
      );

      const execute = async (
        input: z.infer<typeof GenerateInput>,
        ctx: Ctx,
      ): Promise<z.infer<typeof PreviewResult>> => {
        const generator = currentGenerator();
        if (!generator) {
          return { status: "unconfigured" as const, message: UNCONFIGURED_MESSAGE };
        }

        try {
          const prepared = await preparePreviewContext(input, ctx, assets, generator);
          const nowIso = ctx.now().toISOString();

          if (!input.forceRefresh) {
            const cached = await lookupValidCache(repository, assets, prepared.cacheKey, nowIso);
            if (cached) {
              return {
                status: "succeeded" as const,
                assetId: cached.asset_id,
                url: cached.url,
                mime: cached.mime,
                provider: cached.provider,
                label: cached.label ?? undefined,
                prompt: prepared.request.prompt,
                cached: true,
                cacheKey: prepared.cacheKey,
              };
            }
          }

          const images = await generator.generate(prepared.request);
          const first = images[0];
          if (!first) {
            throw new ImageGenerationError("image_generation_empty", undefined, true);
          }

          const info = await assets.put(Buffer.from(first.base64, "base64"), first.mime);
          await saveCacheEntry(repository, {
            cache_key: prepared.cacheKey,
            spec_json: prepared.specJson,
            provider: generator.id,
            model: generator.model ?? "",
            asset_id: info.id,
            url: info.url,
            mime: info.mime,
            label: generator.label,
            // The legacy column is required. Cache hits render the current, fingerprinted prompt.
            prompt: "",
            created_at: nowIso,
            last_hit_at: nowIso,
          });

          return {
            status: "succeeded" as const,
            assetId: info.id,
            url: info.url,
            mime: info.mime,
            provider: generator.id,
            label: generator.label,
            prompt: prepared.request.prompt,
            cached: false,
            cacheKey: prepared.cacheKey,
          };
        } catch (error) {
          return {
            status: "failed" as const,
            message:
              error instanceof ImageGenerationError ? error.message : "image_generation_failed",
            error:
              error instanceof ImageGenerationError
                ? failureDetails(error)
                : { code: "image_generation_failed", retryable: false },
          };
        }
      };

      registrar.capability(
        defineCapability({
          id: "preview.generate",
          risk: "side_effect",
          input: GenerateInput,
          output: PreviewResult,
          handler: async (input, ctx) => {
            let jobId: string | undefined;
            if (jobStore) {
              try {
                const record = await jobStore.create("preview.generate", {
                  scene: input.scene,
                  forceRefresh: input.forceRefresh,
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
