import {
  type Ctx,
  defaultApparelComplexity,
  defineCapability,
  ImageGenerationError,
  type ModuleRegistrar,
  PosePresetSchema,
  PosePreviewInput,
  type PreviewBatchResult,
  PreviewCandidate,
  PreviewFailure,
  type PreviewGenerateResult,
  z,
} from "@freestyle/sdk";
import { combineQuotes, scoreBatch, toCandidate } from "./batch";
import {
  CostRangeSchema,
  checkReferenceLimit,
  failureDetails,
  UNCONFIGURED_MESSAGE,
} from "./execution";
import type { GenerateSchema, PreviewQuote } from "./index";
import {
  checkPoseSupport,
  type PoseDependencies,
  type PoseEstimate,
  PoseResult,
  poseExecution,
} from "./pose";
import {
  convertRangeToCny,
  estimateGenerationCost,
  formatCurrencyDisplay,
  resolveUsdToCny,
} from "./pricing";

const Route = z.enum([
  "subject_only_stage2",
  "reuse_anchor_stage2_only",
  "chain_stage1_then_stage2",
]);
const Step = z.object({
  stage: z.enum(["stage1", "stage2"]),
  cached: z.boolean(),
  elapsedMs: z.number().optional(),
  estimatedCostUsd: CostRangeSchema,
  warnings: z.array(z.string()).optional(),
});
const Common = z.object({
  route: Route,
  pipelineTrace: z.array(Step),
  resolvedAnchor: PreviewCandidate.optional(),
  message: z.string().optional(),
  error: PreviewFailure.optional(),
});
const Estimate = Common.extend({
  creativePlanner: z.enum(["llm", "image"]).optional(),
  configured: z.boolean(),
  cacheHit: z.boolean(),
  provider: z.string().optional(),
  model: z.string().optional(),
  estimatedCostUsd: CostRangeSchema.optional(),
  estimatedCostCny: CostRangeSchema.optional(),
  currencyDisplay: z.string().optional(),
});
const Output = Common.extend({
  status: z.enum(["succeeded", "failed", "unconfigured"]),
  result: PoseResult.optional(),
});

type Quote = Pick<
  z.infer<typeof PoseEstimate>,
  "cacheHit" | "estimatedCostUsd" | "warnings" | "error" | "usdToCny"
>;

function step(stage: "stage1" | "stage2", quote: Quote): z.infer<typeof Step> {
  if (quote.error || !quote.estimatedCostUsd)
    throw new ImageGenerationError(
      quote.error?.code ?? "preview_estimate_failed",
      quote.error?.status,
      quote.error?.retryable ?? false,
    );
  return {
    stage,
    cached: quote.cacheHit,
    estimatedCostUsd: quote.estimatedCostUsd,
    warnings: quote.warnings,
  };
}

function winner({ candidates, recommendedVariantIndex }: PreviewBatchResult) {
  return (
    candidates.find((candidate) => candidate.variantIndex === recommendedVariantIndex) ??
    candidates[0]
  );
}

export function registerLookCapabilities(
  registrar: ModuleRegistrar,
  generateInput: GenerateSchema,
  { assets, currentGenerator, currentLlm, scenes, options, evaluator }: PoseDependencies,
) {
  const Input = PosePreviewInput.omit({ subjectOnly: true })
    .extend({
      mode: z.enum(["auto_pipeline", "subject_only"]).default("auto_pipeline"),
      anchorResultAssetId: z.string().min(1).optional(),
      posePreset: PosePresetSchema.default("natural_candid"),
      stage1: generateInput
        .extend({
          scene: z.enum(["apparel", "outfit"]).default("apparel"),
          subjectAssetId: z.string().min(1).optional(),
        })
        .optional(),
    })
    .refine(
      (input) =>
        input.mode === "subject_only"
          ? !!input.originalSubjectAssetId
          : input.stage1
            ? !!(input.stage1.subjectAssetId || input.originalSubjectAssetId)
            : !!input.anchorResultAssetId,
      "preview_look_missing_source",
    );
  type Input = z.infer<typeof Input>;

  async function existing(id: string) {
    const asset = await assets.get(id);
    if (!asset?.info.mime.startsWith("image/"))
      throw new ImageGenerationError("preview_asset_not_found", undefined, false);
    return toCandidate(0, asset.info, true);
  }

  async function plan(input: Input, ctx: Ctx) {
    const { mode, stage1, anchorResultAssetId, ...poseOptions } = input;
    const subjectOnly = mode === "subject_only";
    let route: z.infer<typeof Route> = subjectOnly
      ? "subject_only_stage2"
      : stage1
        ? "chain_stage1_then_stage2"
        : "reuse_anchor_stage2_only";
    const pipelineTrace: z.infer<typeof Step>[] = [];
    const generator = currentGenerator();
    if (!generator)
      return {
        route,
        pipelineTrace,
        configured: false,
        cacheHit: false,
        message: UNCONFIGURED_MESSAGE,
      };
    try {
      checkPoseSupport(generator);
      const freestyle = input.posePreset === "ai_freestyle";
      if (!freestyle && input.scenePresetId && !(await scenes.get(input.scenePresetId)))
        throw new ImageGenerationError("preview_scene_preset_not_found", undefined, false);
      const originalSubjectAssetId = input.originalSubjectAssetId ?? stage1?.subjectAssetId;
      const pose = { ...poseOptions, subjectOnly, originalSubjectAssetId };
      let resolvedAnchor: PreviewCandidate | undefined;
      let pending: z.infer<GenerateSchema> | undefined;
      if (subjectOnly) {
        resolvedAnchor = await existing(originalSubjectAssetId ?? "");
      } else if (stage1) {
        const request = {
          ...stage1,
          subjectAssetId: stage1.subjectAssetId ?? originalSubjectAssetId ?? "",
          complexity: stage1.complexity ?? defaultApparelComplexity(generator.model),
          visualGuideMode:
            stage1.visualGuideMode ??
            (stage1.visualGuideAssetId ? "client_composite" : "auto_server"),
        } as const;
        if (originalSubjectAssetId && originalSubjectAssetId !== request.subjectAssetId)
          await existing(originalSubjectAssetId);
        const first = (await ctx.call("preview.estimate", request)) as PreviewQuote;
        const entry = step("stage1", first);
        if (request.width || request.calibration || request.proportion)
          pose.sourceDimensions ??= first.resolution;
        const selected = first.candidates.find((c) => c.assetId === anchorResultAssetId);
        if (selected) {
          route = "reuse_anchor_stage2_only";
          resolvedAnchor = selected;
        } else {
          pipelineTrace.push(entry);
          if (!first.cacheHit) pending = request;
          else if (first.candidates.length === 1) resolvedAnchor = first.candidates[0];
          else {
            const evaluated = await scoreBatch(
              first.candidates,
              request.scene,
              request.subjectAssetId,
              assets,
              evaluator,
              {
                anchors: request.calibration?.anchors,
                garmentAssetId: request.referenceRoles
                  ? request.referenceRoles.find((ref) => ref.role === "garment")?.assetId
                  : request.referenceAssetIds.find((id) => id !== request.subjectAssetId),
              },
            );
            resolvedAnchor = winner(evaluated);
          }
        }
      } else resolvedAnchor = await existing(anchorResultAssetId ?? "");

      let second: Quote;
      if (resolvedAnchor) {
        second = (await ctx.call("preview.estimatePose", {
          ...pose,
          anchorResultAssetId: resolvedAnchor.assetId,
        })) as Quote;
      } else {
        // The future anchor has no content hash yet. Price it as a miss, with the original as Image 2.
        checkReferenceLimit(generator, 2);
        const { resolution, quality } = poseExecution(generator, pose);
        const price = estimateGenerationCost({
          generator,
          ...resolution,
          quality,
          referenceImageCount: 2,
          usdToCny: options?.usdToCny,
          overrides: options?.pricingOverrides,
        });
        second = {
          ...combineQuotes(price, input.candidateCount === 2 ? [price] : []),
          cacheHit: false,
        };
      }
      pipelineTrace.push(step("stage2", second));
      const sum = (key: "min" | "max") =>
        Number(pipelineTrace.reduce((total, s) => total + s.estimatedCostUsd[key], 0).toFixed(6));
      const estimatedCostUsd = { min: sum("min"), max: sum("max") };
      const estimatedCostCny = convertRangeToCny(
        estimatedCostUsd,
        resolveUsdToCny(second.usdToCny),
      );
      const cacheHit = pipelineTrace.every((s) => s.cached);
      return {
        route,
        pipelineTrace,
        configured: true,
        cacheHit,
        resolvedAnchor,
        pending,
        pose,
        provider: generator.id,
        model: generator.model,
        estimatedCostUsd,
        estimatedCostCny,
        currencyDisplay: formatCurrencyDisplay(estimatedCostCny, cacheHit),
        creativePlanner: freestyle ? (currentLlm() ? "llm" : "image") : undefined,
      };
    } catch (error) {
      if (!(error instanceof ImageGenerationError)) throw error;
      return {
        route,
        pipelineTrace,
        configured: true,
        cacheHit: false,
        message: error.message,
        error: failureDetails(error),
      };
    }
  }

  registrar.capability(
    defineCapability({
      id: "preview.estimateLook",
      risk: "read",
      input: Input,
      output: Estimate,
      handler: async (input, ctx) => Estimate.parse(await plan(input, ctx)),
    }),
  );
  registrar.capability(
    defineCapability({
      id: "preview.generateLook",
      risk: "side_effect",
      input: Input,
      output: Output,
      async handler(input, ctx): Promise<z.infer<typeof Output>> {
        const {
          route,
          pipelineTrace,
          pose,
          pending,
          resolvedAnchor: existingAnchor,
          configured,
          error,
          message,
        } = await plan(input, ctx);
        const trace = { route, pipelineTrace };
        if (!pose)
          return { ...trace, status: configured ? "failed" : "unconfigured", error, message };
        let resolvedAnchor = existingAnchor;
        const first = pipelineTrace[0];
        if (first?.stage === "stage1") {
          first.elapsedMs = 0;
          if (pending) {
            const start = Date.now();
            const result = (await ctx.call("preview.generate", pending)) as PreviewGenerateResult;
            first.elapsedMs = Date.now() - start;
            first.warnings = result.warnings;
            if (result.status !== "succeeded")
              return {
                route,
                pipelineTrace: [first],
                status: result.status,
                message: result.message,
                error: result.status === "failed" ? result.error : undefined,
              };
            resolvedAnchor = winner(result);
            first.cached = result.candidates.every((c) => c.cached);
            if (first.cached) first.estimatedCostUsd = { min: 0, max: 0 };
          }
        }
        if (!resolvedAnchor)
          return { ...trace, status: "failed", message: "preview_anchor_missing" };
        const start = Date.now();
        const result = (await ctx.call("preview.derivePose", {
          ...pose,
          anchorResultAssetId: resolvedAnchor.assetId,
        })) as z.infer<typeof PoseResult>;
        const last = pipelineTrace.at(-1);
        if (last) {
          last.elapsedMs = Date.now() - start;
          last.warnings = result.warnings;
          if (result.status === "succeeded") {
            last.cached = result.candidates.every((c) => c.cached);
            last.estimatedCostUsd = result.estimatedCostUsd;
          }
        }
        return {
          ...trace,
          resolvedAnchor,
          result,
          status: result.status,
          message: result.status === "succeeded" ? undefined : result.message,
          error: result.status === "failed" ? result.error : undefined,
        };
      },
    }),
  );
}
