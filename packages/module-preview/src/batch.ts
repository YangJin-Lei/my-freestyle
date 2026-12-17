import { randomUUID } from "node:crypto";
import {
  type AssetInfo,
  type AssetStore,
  type FitEvaluatorPort,
  ImageGenerationError,
  type PreviewBatchResult,
  type PreviewCandidate,
  type PreviewDiagnostic,
  type ScoreCandidatesInput,
  ScoreCandidatesResult,
} from "@freestyle/sdk";
import { evaluatorImage } from "./faces";
import {
  type CostEstimationResult,
  type CostRangeUsd,
  convertRangeToCny,
  formatCurrencyDisplay,
} from "./pricing";

export function variantIndices(count: 1 | 2): readonly [0, ...1[]] {
  return count === 2 ? [0, 1] : [0];
}

export function toCandidate(
  variantIndex: number,
  asset: Pick<AssetInfo, "id" | "url" | "mime">,
  cached: boolean,
  details?: Pick<PreviewCandidate, "specLabel" | "proportion" | "width" | "height">,
): PreviewCandidate {
  return {
    variantIndex,
    label: variantIndex === 0 ? "A" : "B",
    assetId: asset.id,
    url: asset.url,
    mime: asset.mime,
    cached,
    ...details,
  };
}

export function estimateBatch(candidates: PreviewCandidate[] = []): PreviewBatchResult {
  return { batchId: randomUUID(), candidates, evaluatorStatus: "skipped" };
}

export function coalesceCandidate<T extends { readonly cached: boolean }>(
  pending: Map<string, Promise<T>>,
  key: string,
  refresh: boolean | undefined,
  execute: () => Promise<T>,
): Promise<T> {
  const existing = pending.get(key);
  if (existing) {
    return existing.then((result) =>
      refresh && result.cached ? coalesceCandidate(pending, key, refresh, execute) : result,
    );
  }
  const operation = execute().finally(() => pending.delete(key));
  pending.set(key, operation);
  return operation;
}

export async function settleCandidates<T>(
  count: 1 | 2,
  execute: (variantIndex: number) => Promise<T>,
  action: "生成" | "估价" = "生成",
) {
  const results = await Promise.allSettled(variantIndices(count).map(execute));
  const successes = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  const warnings = results.flatMap((result, variantIndex) => {
    if (result.status === "fulfilled") return [];
    const code =
      result.reason instanceof ImageGenerationError
        ? result.reason.code
        : "image_generation_failed";
    return [`候选 ${variantIndex === 0 ? "A" : "B"} ${action}失败（${code}）`];
  });
  const first = results[0];
  return {
    successes,
    warnings: warnings.length ? warnings : undefined,
    failure: first?.status === "rejected" ? (first.reason as unknown) : undefined,
  };
}

interface BatchScoringOptions {
  readonly preserveBackground?: boolean;
  readonly garmentAssetId?: string;
  readonly anchors?: { readonly headTopY?: number; readonly footBottomY?: number };
}

export async function scoreBatch(
  candidates: PreviewCandidate[],
  stage: ScoreCandidatesInput["stage"] | "hair",
  referenceAssetId: string,
  assets: AssetStore,
  evaluator?: FitEvaluatorPort,
  options: BatchScoringOptions = {},
): Promise<PreviewBatchResult> {
  const batch = estimateBatch(candidates);
  if (!evaluator || stage === "hair") return batch;
  const unavailable = { ...batch, evaluatorStatus: "unavailable" as const };
  try {
    const toImage = async (assetId: string) => {
      const asset = await assets.get(assetId);
      if (!asset) throw new Error("preview_evaluator_asset_missing");
      return evaluatorImage(asset);
    };
    const garmentAssetId = stage === "apparel" ? options.garmentAssetId : undefined;
    const [reference, images, garment] = await Promise.all([
      toImage(referenceAssetId),
      Promise.all(
        candidates.map(async ({ assetId, variantIndex, proportion }) => ({
          variantIndex,
          assetId,
          ...(await toImage(assetId)),
          anchorTopY: normalizedAnchor(proportion?.anchor.topY),
          targetBottomY: proportion?.anchor.bottomY,
          headTopY: normalizedAnchor(options.anchors?.headTopY),
          footBottomY: normalizedAnchor(options.anchors?.footBottomY),
        })),
      ),
      garmentAssetId ? toImage(garmentAssetId).catch(() => undefined) : undefined,
    ]);
    const parsed = ScoreCandidatesResult.safeParse(
      await evaluator.scoreCandidates({
        batchId: batch.batchId,
        stage,
        reference,
        garment,
        candidates: images,
        preserveBackground: options.preserveBackground,
      }),
    );
    if (!parsed.success) return unavailable;
    const indices = new Set(candidates.map(({ variantIndex }) => variantIndex));
    const scores = new Map(
      parsed.data.candidates
        .filter(({ variantIndex }) => indices.has(variantIndex))
        .map(({ variantIndex, objectiveScore }) => [variantIndex, objectiveScore]),
    );
    if (scores.size === 0) return unavailable;
    const [best, second] = [...scores].sort((a, b) => b[1].overall - a[1].overall || a[0] - b[0]);
    const stabler =
      best && second && Number((best[1].overall - second[1].overall).toFixed(1)) >= 3
        ? best[0]
        : undefined;
    const recommended = parsed.data.recommendedVariantIndex;
    const diagnostics = candidates.flatMap(({ assetId, variantIndex }): PreviewDiagnostic[] => {
      const score = scores.get(variantIndex);
      if (!score || (score.faceStability >= 62 && (score.faceCosineSimilarity ?? 1) >= 0.55)) {
        return [];
      }
      return [
        {
          code: "face_identity_drift",
          assetId,
          variantIndex,
          faceStability: score.faceStability,
          faceCosineSimilarity: score.faceCosineSimilarity,
          faceEngine: score.faceEngine,
        },
      ];
    });
    return {
      ...batch,
      evaluatorStatus: "scored",
      hemDeltaComparison: parsed.data.hemDeltaComparison,
      ...(diagnostics.length > 0 && { diagnostics, warnings: ["face_identity_drift"] }),
      recommendedVariantIndex:
        recommended !== undefined && scores.has(recommended) ? recommended : stabler,
      candidates: candidates.map((candidate) => {
        const score = scores.get(candidate.variantIndex);
        if (!score) return candidate;
        const { badge: _serviceBadge, ...objectiveScore } = score;
        return {
          ...candidate,
          objectiveScore:
            candidate.variantIndex === stabler
              ? { ...objectiveScore, badge: "objectively_stabler" }
              : objectiveScore,
        };
      }),
    };
  } catch {
    return unavailable;
  }
}

function normalizedAnchor(value?: number): number | undefined {
  return value !== undefined && value >= 0 && value <= 1 ? value : undefined;
}

export function combineQuotes(
  first: CostEstimationResult,
  rest: readonly CostEstimationResult[],
): CostEstimationResult {
  if (rest.length === 0) return first;
  const quotes = [first, ...rest];
  const sum = (getRange: (quote: CostEstimationResult) => CostRangeUsd) => ({
    min: Number(quotes.reduce((total, quote) => total + getRange(quote).min, 0).toFixed(4)),
    max: Number(quotes.reduce((total, quote) => total + getRange(quote).max, 0).toFixed(4)),
  });
  const estimatedCostUsd = sum((quote) => quote.estimatedCostUsd);
  const estimatedCostCny = convertRangeToCny(estimatedCostUsd, first.usdToCny);
  const fullyCached = quotes.every(({ matchedRuleId }) => matchedRuleId === "cache_hit");
  return {
    ...first,
    estimatedCostUsd,
    estimatedCostCny,
    currencyDisplay: formatCurrencyDisplay(estimatedCostCny, fullyCached),
    costBreakdown: {
      referenceImageCount: quotes.reduce(
        (total, quote) => total + quote.costBreakdown.referenceImageCount,
        0,
      ),
      outputUsd: sum((quote) => quote.costBreakdown.outputUsd),
      inputImagesUsd: sum((quote) => quote.costBreakdown.inputImagesUsd),
    },
    note: [...new Set(quotes.map(({ note }) => note))].join("。"),
  };
}
