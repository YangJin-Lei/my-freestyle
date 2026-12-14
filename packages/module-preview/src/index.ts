import { calibrateGarmentProportion, type ProportionInput } from "@freestyle/fit-kit";
import {
  type AssetStore,
  type Ctx,
  defineCapability,
  defineModule,
  type HistoryView,
  type ImageGenerator,
  type ImageRef,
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
  type NormalizedPreviewCacheSpec,
  peekCacheHit,
  previewMigrations,
  saveCacheEntry,
} from "./cache";
import { estimateGenerationCost, type PricingTierRule, resolveResolution } from "./pricing";
import { buildPrompt, type PreviewProportionSpec } from "./prompts";

const manifest = ModuleManifest.parse(rawManifest);

const SizeChartInputRow = z.object({
  label: z.string().min(1),
  measurements: z.record(z.string(), z.number().positive()),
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
  isMirrorSelfie: z.boolean().optional(),
});

const CameraPerspectiveSchema = z.object({
  source: z.enum(["user_manual", "exif", "user_preset", "inferred"]),
  focalLength35mm: z.number().positive().optional(),
  estimatedDistanceCm: z.number().positive().optional(),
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
  hemPlacementDescription: z.string().min(1),
  estimatedWaistY: z.number(),
  estimatedHipY: z.number(),
  cameraPerspective: CameraPerspectiveSchema.optional(),
  warnings: z.array(z.string()).readonly(),
  garmentLengthCm: z.number().positive().optional(),
  sleeveLengthCm: z.number().positive().optional(),
});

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
  body: z.object({
    heightCm: z.number().positive().optional(),
    shoulderCm: z.number().positive().optional(),
    chestCm: z.number().positive().optional(),
    waistCm: z.number().positive().optional(),
    torsoLengthCm: z.number().positive().optional(),
  }),
  garment: z.object({
    garmentLengthCm: z.number().positive(),
    garmentShoulderCm: z.number().positive(),
    garmentChestCm: z.number().positive(),
    sleeveLengthCm: z.number().positive().optional(),
  }),
  camera: CameraInputSchema.optional(),
});

const OutfitItemMeasurementsSchema = z.object({
  lengthCm: z.number().positive().optional(),
  shoulderWidthCm: z.number().positive().optional(),
  chestCm: z.number().positive().optional(),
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
  width: z.number().int().positive().max(4096).optional(),
  height: z.number().int().positive().max(4096).optional(),
  forceRefresh: z.boolean().optional(),
});

const EstimateInput = GenerateInput.extend({
  scene: z.enum(["apparel", "hair", "outfit"]).default("apparel"),
  subjectAssetId: z.string().min(1).optional(),
  quality: z.string().min(1).optional(),
  referenceImageCount: z.number().int().min(0).max(20).optional(),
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

interface LoadedReferences {
  readonly references: ImageRef[];
  readonly hashesById: Readonly<Record<string, string>>;
}

async function loadReferences(
  assets: AssetStore,
  entries: readonly { readonly id: string; readonly kind: ImageRef["kind"] }[],
): Promise<LoadedReferences> {
  const seen = new Set<string>();
  const references: ImageRef[] = [];
  const hashesById: Record<string, string> = {};
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    const asset = await assets.get(entry.id);
    if (!asset) {
      throw new Error(`preview_asset_not_found:${entry.id}`);
    }
    hashesById[entry.id] = computeBytesSha256(asset.bytes);
    references.push({
      id: entry.id,
      kind: entry.kind,
      uri: `data:${asset.info.mime};base64,${Buffer.from(asset.bytes).toString("base64")}`,
    });
  }
  return { references, hashesById };
}

function resolveProportion(
  input: {
    readonly proportion?: PreviewProportionSpec;
    readonly calibration?: z.infer<typeof CalibrationInputSchema>;
  },
  profile: ProfileView,
): PreviewProportionSpec | undefined {
  if (input.proportion) {
    const garmentLengthCm =
      input.proportion.garmentLengthCm ?? input.calibration?.garment.garmentLengthCm;
    const sleeveLengthCm =
      input.proportion.sleeveLengthCm ?? input.calibration?.garment.sleeveLengthCm;
    if (
      garmentLengthCm !== input.proportion.garmentLengthCm ||
      sleeveLengthCm !== input.proportion.sleeveLengthCm
    ) {
      return {
        ...input.proportion,
        ...(garmentLengthCm !== undefined ? { garmentLengthCm } : {}),
        ...(sleeveLengthCm !== undefined ? { sleeveLengthCm } : {}),
      };
    }
    return input.proportion;
  }
  if (!input.calibration) {
    return undefined;
  }
  const heightCm = input.calibration.body.heightCm ?? profile.body?.heightCm;
  if (heightCm === undefined) {
    throw new Error("preview_calibration_height_missing");
  }
  const calibrationInput: ProportionInput = {
    photo: input.calibration.photo,
    anchors: input.calibration.anchors,
    body: {
      heightCm,
      shoulderCm: input.calibration.body.shoulderCm ?? profile.body?.shoulderWidthCm,
      chestCm: input.calibration.body.chestCm ?? profile.body?.chestCm,
      waistCm: input.calibration.body.waistCm ?? profile.body?.waistCm,
      torsoLengthCm: input.calibration.body.torsoLengthCm,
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
  readonly references: ImageRef[];
  readonly prompt: string;
  readonly proportion?: PreviewProportionSpec;
  readonly cacheKey: string;
  readonly specJson: string;
  readonly width: number;
  readonly height: number;
}

async function preparePreviewContext(
  input: z.infer<typeof GenerateInput>,
  ctx: Ctx,
  assets: AssetStore,
  generator: Pick<ImageGenerator, "id" | "model">,
): Promise<PreparedPreviewContext> {
  const profile = (await ctx.call("profile.get", {})) as ProfileView;
  let purchase: PurchaseRecord | undefined;
  if (input.purchaseId) {
    const history = (await ctx.call("history.list", {})) as HistoryView;
    purchase = history.purchases.find((record) => record.id === input.purchaseId);
    if (!purchase) {
      throw new Error(`preview_purchase_not_found:${input.purchaseId}`);
    }
  }

  const proportion = resolveProportion(input, profile);
  const referenceEntries: { readonly id: string; readonly kind: ImageRef["kind"] }[] = [
    { id: input.subjectAssetId, kind: "user_photo" },
    ...(purchase?.sizeAssetId ? [{ id: purchase.sizeAssetId, kind: "reference" as const }] : []),
    ...(input.compositeAssetId ? [{ id: input.compositeAssetId, kind: "reference" as const }] : []),
  ];
  const seenIds = new Set<string>(referenceEntries.map((entry) => entry.id));
  const orderedProductIds: string[] = [];

  for (const item of input.outfitItems) {
    if (item.assetId && !seenIds.has(item.assetId)) {
      seenIds.add(item.assetId);
      orderedProductIds.push(item.assetId);
      referenceEntries.push({ id: item.assetId, kind: "product" });
    }
  }
  for (const id of input.referenceAssetIds) {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      orderedProductIds.push(id);
      referenceEntries.push({ id, kind: "product" });
    }
  }

  const { references, hashesById } = await loadReferences(assets, referenceEntries);
  const imageIndexByAssetId = new Map<string, number>();
  references.forEach((ref, index) => {
    imageIndexByAssetId.set(ref.id, index + 1);
  });

  const promptOutfitItems = input.outfitItems.map((item) => ({
    ...item,
    imageIndex: item.assetId ? imageIndexByAssetId.get(item.assetId) : undefined,
  }));

  const hasCompositeBase = Boolean(input.hasCompositeBase || input.compositeAssetId);
  const prompt = buildPrompt(
    {
      ...input,
      outfitItems: promptOutfitItems,
      purchase,
      proportion,
      hasCompositeBase,
    },
    profile,
  );

  const resolution = resolveResolution(input.width, input.height);
  const normalizedOutfitItems = input.outfitItems.map((item) => ({
    slot: item.slot,
    title: item.title,
    assetId: item.assetId,
    assetSha256: item.assetId ? hashesById[item.assetId] : undefined,
    measurements: item.measurements,
    placement: item.placement,
  }));
  const normalizedSpec: NormalizedPreviewCacheSpec = {
    scene: input.scene,
    provider: generator.id,
    model: generator.model ?? "",
    width: resolution.width,
    height: resolution.height,
    subjectSha256: hashesById[input.subjectAssetId] ?? "",
    sizeTagSha256: purchase?.sizeAssetId ? hashesById[purchase.sizeAssetId] : undefined,
    compositeSha256: input.compositeAssetId ? hashesById[input.compositeAssetId] : undefined,
    referenceSha256s: orderedProductIds.map((id) => hashesById[id] ?? ""),
    hasCompositeBase,
    title: purchase?.title ?? input.title,
    brand: purchase?.brand ?? input.brand,
    sizeLabel: purchase?.sizeLabel ?? input.sizeLabel,
    sizeChart: input.sizeChart,
    itemNames: input.itemNames,
    itemCategories: input.itemCategories,
    outfitItems: normalizedOutfitItems.length > 0 ? normalizedOutfitItems : undefined,
    notes: input.notes,
    proportion,
    ...(input.calibration?.camera ? { camera: input.calibration.camera } : {}),
    profile,
  };
  const { cacheKey, specJson } = buildPreviewCacheKey(normalizedSpec);

  return {
    references,
    prompt,
    proportion,
    cacheKey,
    specJson,
    width: resolution.width,
    height: resolution.height,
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
            const resolution = resolveResolution(input?.width, input?.height);
            if (!generator) {
              return {
                configured: false,
                message: UNCONFIGURED_MESSAGE,
                resolution,
                cacheHit: false,
              };
            }

            let cacheHit = false;
            let cacheKey: string | undefined;
            let cachedAssetId: string | undefined;
            let proportion: PreviewProportionSpec | undefined = input?.proportion;
            let referenceImageCount = countPreUploadReferences(input);

            if (input?.subjectAssetId) {
              const prepared = await preparePreviewContext(
                { ...input, subjectAssetId: input.subjectAssetId },
                ctx,
                assets,
                generator,
              );
              cacheKey = prepared.cacheKey;
              proportion = prepared.proportion;
              referenceImageCount = input.referenceImageCount ?? prepared.references.length;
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
              quality: input?.quality,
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
                prompt: cached.prompt,
                cached: true,
                cacheKey: prepared.cacheKey,
              };
            }
          }

          const images = await generator.generate({
            prompt: prepared.prompt,
            references: prepared.references,
            params:
              input.width && input.height
                ? { width: input.width, height: input.height }
                : undefined,
            tier: 1,
          });
          const first = images[0];
          if (!first) {
            throw new Error("image_generation_empty");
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
            prompt: prepared.prompt,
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
            prompt: prepared.prompt,
            cached: false,
            cacheKey: prepared.cacheKey,
          };
        } catch (error) {
          return {
            status: "failed" as const,
            message: error instanceof Error ? error.message : String(error),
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
                  purchaseId: input.purchaseId,
                  itemNames: input.itemNames,
                  title: input.title,
                  brand: input.brand,
                  sizeLabel: input.sizeLabel,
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
              await jobStore
                .update(jobId, {
                  status: result.status === "failed" ? "failed" : "succeeded",
                  result,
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
