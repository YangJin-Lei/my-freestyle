import {
  type AssetInfo,
  type AssetStore,
  defineCapability,
  type FitEvaluatorPort,
  ImageCap,
  ImageGenerationError,
  type ImageGenerator,
  type LLMProvider,
  type ModuleRegistrar,
  PosePreviewInput,
  PreviewBatchResult,
  PreviewFailure,
  type StoredAsset,
  z,
} from "@freestyle/sdk";
import {
  coalesceCandidate,
  combineQuotes,
  estimateBatch,
  scoreBatch,
  settleCandidates,
  toCandidate,
  variantIndices,
} from "./batch";
import {
  buildCandidateCacheKey,
  computeBytesSha256,
  lookupValidCache,
  peekCacheHit,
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
import { type Concept, directShoot } from "./freestyle";
import { buildPosePrompt } from "./pose-prompts";
import {
  type CostEstimationResult,
  estimateGenerationCost,
  type PricingTierRule,
  resolveResolution,
} from "./pricing";
import type { SceneRegistry } from "./scene-registry";

type PoseInput = z.output<typeof PosePreviewInput>;

const PoseResolution = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const PosePricing = z.object({
  estimatedCostUsd: CostRangeSchema,
  estimatedCostCny: CostRangeSchema,
  usdToCny: z.number().positive(),
  currencyDisplay: z.string(),
  costBreakdown: CostBreakdownSchema,
  pricingNote: z.string(),
});

export const PoseEstimate = PreviewBatchResult.merge(PosePricing.partial()).extend({
  creativePlanner: z.enum(["llm", "image"]).optional(),
  configured: z.boolean(),
  provider: z.string().optional(),
  label: z.string().optional(),
  model: z.string().optional(),
  resolution: PoseResolution,
  cacheHit: z.boolean(),
  cacheKey: z.string().optional(),
  cachedAssetId: z.string().optional(),
  message: z.string().optional(),
  error: PreviewFailure.optional(),
});

export const PoseResult = z.discriminatedUnion("status", [
  PreviewBatchResult.merge(PosePricing).extend({
    status: z.literal("succeeded"),
    assetId: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    mime: z.string().min(1).optional(),
    provider: z.string().min(1),
    label: z.string().optional(),
    prompt: z.string().min(1).optional(),
    cached: z.boolean().optional(),
    cacheKey: z.string().optional(),
    resolution: PoseResolution,
  }),
  PreviewBatchResult.partial().extend({ status: z.literal("unconfigured"), message: z.string() }),
  PreviewBatchResult.partial().extend({
    status: z.literal("failed"),
    message: z.string(),
    error: PreviewFailure,
  }),
]);

function hashText(value: string): string {
  return computeBytesSha256(Buffer.from(value, "utf8"));
}

async function loadPoseAsset(assets: AssetStore, id: string): Promise<StoredAsset> {
  const asset = await assets.get(id);
  if (!asset) throw new ImageGenerationError("preview_asset_not_found", undefined, false);
  return asset;
}

function poseSourceDimensions(dimensions: PoseInput["sourceDimensions"]) {
  if (!dimensions) return undefined;
  // Preserve the aspect ratio when constraining large source images to the preview pipeline's range.
  const scale = Math.min(1, 4096 / Math.max(dimensions.width, dimensions.height));
  return { width: dimensions.width * scale, height: dimensions.height * scale };
}

export function checkPoseSupport(generator: ImageGenerator) {
  if (
    !generator.capabilities.has(ImageCap.ReferenceImages) &&
    !generator.capabilities.has(ImageCap.MultiReference) &&
    !generator.capabilities.has(ImageCap.Edit)
  ) {
    throw new ImageGenerationError("preview_pose_requires_reference_images", undefined, false);
  }
}

export function poseExecution(
  generator: ImageGenerator,
  input: Pick<PoseInput, "sourceDimensions" | "quality" | "complexity">,
) {
  return resolveImageExecution(
    generator,
    poseSourceDimensions(input.sourceDimensions),
    input.quality,
    input.complexity,
  );
}

async function preparePose(
  assets: AssetStore,
  generator: ImageGenerator,
  input: PoseInput,
  scenes: SceneRegistry,
  planner?: LLMProvider,
) {
  checkPoseSupport(generator);

  const anchor = await loadPoseAsset(assets, input.anchorResultAssetId);
  const anchorSha256 = computeBytesSha256(anchor.bytes);
  const original =
    input.originalSubjectAssetId && input.originalSubjectAssetId !== input.anchorResultAssetId
      ? await loadPoseAsset(assets, input.originalSubjectAssetId)
      : undefined;
  const originalSha256 = original && computeBytesSha256(original.bytes);
  const identityRefs =
    original && originalSha256 && originalSha256 !== anchorSha256
      ? [{ asset: original, role: "pose_identity" as const, contentSha256: originalSha256 }]
      : [];
  const references = [
    { asset: anchor, role: "pose_anchor" as const, contentSha256: anchorSha256 },
    ...identityRefs,
  ];
  checkReferenceLimit(generator, references.length);

  const freestyle = input.posePreset === "ai_freestyle";
  const scene =
    !freestyle && input.scenePresetId ? await scenes.get(input.scenePresetId) : undefined;
  if (!freestyle && input.scenePresetId && !scene) {
    throw new ImageGenerationError("preview_scene_preset_not_found", undefined, false);
  }
  const preserveBackground =
    !freestyle && (scene ? scene.id === "keep_original" : input.preserveBackground);
  const resolved = poseExecution(generator, input);
  const concepts: Concept[] =
    freestyle && planner ? await directShoot(planner, input).catch(() => []) : [];
  const promptFor = (index: number) =>
    buildPosePrompt(
      { ...input, preserveBackground },
      identityRefs.length > 0,
      scene?.promptText,
      scene?.source === "builtin",
      concepts[index],
    );
  const { estimatedDimensions: _estimatedDimensions, ...executedOptions } = resolved.execution;
  const cache = (variantIndex: number) =>
    freestyle
      ? undefined
      : buildCandidateCacheKey(
          {
            kind: "pose_derive",
            posePreset: input.posePreset,
            framing: input.framing,
            preserveBackground,
            scenePresetId: scene?.id,
            sceneContentSha256: scene?.contentSha256,
            // Text can contain personal details. Include it in the key without persisting it.
            customPoseNoteSha256: input.customPoseNote && hashText(input.customPoseNote),
            garmentSummarySha256: input.garmentSummary && hashText(input.garmentSummary),
            requestedQuality: input.quality,
            providerId: generator.id,
            model: generator.model ?? "",
            providerConfiguration: generator.cacheConfiguration,
            promptSha256: hashText(promptFor(variantIndex)),
            references: references.map(({ asset, role, contentSha256 }) => ({
              role,
              mime: asset.info.mime,
              contentSha256,
            })),
            execution: executedOptions,
            ...(!generator.resolveOptions
              ? { sourceWidth: resolved.params?.width, sourceHeight: resolved.params?.height }
              : {}),
          },
          variantIndex,
        );
  return {
    ...resolved,
    references,
    promptFor,
    cache,
    preserveBackground,
    plannerFailed: Boolean(planner && freestyle && !concepts.length),
  };
}

export interface PoseDependencies {
  readonly currentLlm: () => LLMProvider | undefined;
  readonly assets: AssetStore;
  readonly currentGenerator: () => ImageGenerator | undefined;
  readonly scenes: SceneRegistry;
  readonly evaluator?: FitEvaluatorPort;
  readonly options?: {
    readonly pricingOverrides?: readonly PricingTierRule[];
    readonly usdToCny?: number;
  };
}

interface PoseImage {
  readonly asset: Pick<AssetInfo, "id" | "url" | "mime">;
  readonly cached: boolean;
  readonly quote: CostEstimationResult;
}

function poseFailure(error: unknown) {
  const known = error instanceof ImageGenerationError;
  const details = known
    ? failureDetails(error)
    : { code: "image_generation_failed", retryable: false };
  const message = known && error.code === "reference_limit_exceeded" ? error.message : details.code;
  return { message, error: details };
}

export function registerPoseCapabilities(registrar: ModuleRegistrar, deps: PoseDependencies): void {
  const { repository } = registrar;
  const { assets, currentGenerator, options, scenes, evaluator } = deps;
  const pending = new Map<string, Promise<PoseImage>>();

  function quote(
    generator: ImageGenerator,
    prepared: Awaited<ReturnType<typeof preparePose>>,
    cacheHit: boolean,
  ) {
    return estimateGenerationCost({
      generator,
      width: Math.max(1, prepared.resolution.width),
      height: Math.max(1, prepared.resolution.height),
      quality: prepared.quality,
      referenceImageCount: prepared.references.length,
      cacheHit,
      usdToCny: options?.usdToCny,
      overrides: options?.pricingOverrides,
    });
  }

  async function findOrGenerate(
    generator: ImageGenerator,
    prepared: Awaited<ReturnType<typeof preparePose>>,
    cache: ReturnType<typeof buildCandidateCacheKey> | undefined,
    index: number,
    nowIso: string,
    refresh: boolean | undefined,
  ): Promise<PoseImage> {
    const row =
      cache &&
      !refresh &&
      (await lookupValidCache(repository, assets, cache.cacheKey, nowIso, cache.legacyCacheKey));
    const pricing = quote(generator, prepared, Boolean(row));
    if (row) {
      return {
        asset: { id: row.asset_id, url: row.url, mime: row.mime },
        cached: true,
        quote: pricing,
      };
    }

    const [image] = await generator.generate({
      prompt: prepared.promptFor(index),
      references: prepared.references.map(({ asset, role }) => ({
        id: asset.info.id,
        kind: role === "pose_anchor" ? "reference" : "user_photo",
        uri: `data:${asset.info.mime};base64,${Buffer.from(asset.bytes).toString("base64")}`,
      })),
      params: prepared.params,
      execution: prepared.execution,
      tier: 1,
    });
    if (!image) throw new ImageGenerationError("image_generation_empty", undefined, true);

    const asset = await assets.put(Buffer.from(image.base64, "base64"), image.mime);
    if (cache)
      await saveCacheEntry(repository, {
        cache_key: cache.cacheKey,
        spec_json: cache.specJson,
        provider: generator.id,
        label: generator.label,
        model: generator.model ?? "",
        asset_id: asset.id,
        url: asset.url,
        mime: asset.mime,
        prompt: "",
        created_at: nowIso,
        last_hit_at: nowIso,
      });
    return { asset, cached: false, quote: pricing };
  }

  registrar.capability(
    defineCapability({
      id: "preview.estimatePose",
      risk: "read",
      input: PosePreviewInput,
      output: PoseEstimate,
      handler: async (input) => {
        const generator = currentGenerator();
        const dimensions = poseSourceDimensions(input.sourceDimensions);
        const resolution = resolveResolution(
          dimensions && Math.max(1, dimensions.width),
          dimensions && Math.max(1, dimensions.height),
        );
        if (!generator) {
          return {
            ...estimateBatch(),
            configured: false,
            resolution,
            cacheHit: false,
            message: UNCONFIGURED_MESSAGE,
          };
        }
        const provider = { provider: generator.id, label: generator.label, model: generator.model };
        try {
          const prepared = await preparePose(assets, generator, input, scenes);
          const quotes = await Promise.all(
            variantIndices(input.candidateCount).map(async (index) => {
              const cache = prepared.cache(index);
              const cached =
                !cache || input.forceRefresh
                  ? undefined
                  : await peekCacheHit(repository, assets, cache.cacheKey, cache.legacyCacheKey);
              return {
                index,
                cacheKey: cache?.cacheKey,
                cached,
                price: quote(generator, prepared, cached?.hit ?? false),
              };
            }),
          );
          const [first, ...rest] = quotes;
          if (!first) throw new Error("preview_estimate_candidates_missing");
          const { note, ...cost } = combineQuotes(
            first.price,
            rest.map(({ price }) => price),
          );
          return {
            ...estimateBatch(
              quotes.flatMap(({ index, cached }) =>
                cached?.asset ? [toCandidate(index, cached.asset, true)] : [],
              ),
            ),
            configured: true,
            ...provider,
            ...cost,
            pricingNote: note,
            creativePlanner:
              input.posePreset === "ai_freestyle"
                ? deps.currentLlm()
                  ? ("llm" as const)
                  : ("image" as const)
                : undefined,
            cacheHit: quotes.every(({ cached }) => cached?.hit),
            cacheKey: first.cacheKey,
            cachedAssetId: first.cached?.assetId,
          };
        } catch (error) {
          return {
            ...estimateBatch(),
            configured: true,
            ...provider,
            resolution,
            cacheHit: false,
            ...poseFailure(error),
          };
        }
      },
    }),
  );

  registrar.capability(
    defineCapability({
      id: "preview.derivePose",
      risk: "side_effect",
      input: PosePreviewInput,
      output: PoseResult,
      handler: async (input, ctx): Promise<z.infer<typeof PoseResult>> => {
        const generator = currentGenerator();
        const isDual = input.candidateCount === 2;
        if (!generator) {
          return {
            ...(isDual && estimateBatch()),
            status: "unconfigured",
            message: UNCONFIGURED_MESSAGE,
          };
        }
        const preparedPromise = preparePose(
          assets,
          generator,
          input,
          scenes,
          input.posePreset === "ai_freestyle" ? deps.currentLlm() : undefined,
        );
        const nowIso = ctx.now().toISOString();
        const { successes, warnings, failure } = await settleCandidates(
          input.candidateCount,
          async (index) => {
            const prepared = await preparedPromise;
            const cache = prepared.cache(index);
            const execute = () =>
              findOrGenerate(generator, prepared, cache, index, nowIso, input.forceRefresh);
            const result = cache
              ? await coalesceCandidate(pending, cache.cacheKey, input.forceRefresh, execute)
              : await execute();
            return {
              candidate: toCandidate(index, result.asset, result.cached),
              cacheKey: cache?.cacheKey,
              quote: result.quote,
            };
          },
        );
        const [first, ...rest] = successes;
        if (!first)
          return {
            status: "failed",
            ...poseFailure(failure),
            ...(isDual && { ...estimateBatch(), warnings }),
          };
        const prepared = await preparedPromise;
        const evaluated = await scoreBatch(
          successes.map(({ candidate }) => candidate),
          "pose",
          input.anchorResultAssetId,
          assets,
          evaluator,
          { preserveBackground: prepared.preserveBackground },
        );
        const a = first.candidate.variantIndex === 0 ? first : undefined;
        const { note, ...cost } = combineQuotes(
          first.quote,
          rest.map(({ quote }) => quote),
        );
        return {
          ...evaluated,
          status: "succeeded",
          assetId: a?.candidate.assetId,
          url: a?.candidate.url,
          mime: a?.candidate.mime,
          provider: generator.id,
          label: generator.label,
          prompt: a && prepared.promptFor(0),
          cached: a?.candidate.cached,
          cacheKey: a?.cacheKey,
          ...cost,
          pricingNote: note,
          warnings:
            warnings || prepared.plannerFailed
              ? [
                  ...(warnings ?? []),
                  ...(prepared.plannerFailed ? ["freestyle_image_directed"] : []),
                  ...(evaluated.warnings ?? []),
                ]
              : evaluated.warnings,
        };
      },
    }),
  );
}
