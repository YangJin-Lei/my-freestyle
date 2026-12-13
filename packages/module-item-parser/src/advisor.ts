import {
  type FitAdvice,
  type HistoryView,
  type LLMProvider,
  type Offer,
  type ProfileView,
  z,
} from "@freestyle/sdk";
import { buildStableUserPrefix, canonicalJsonStringify } from "./cache-discipline";
import type { AdviseFitOutput, CacheTelemetry, FitRiskPoints, ParsedUpperItem } from "./contracts";
import { parseLlmJson } from "./json-extract";

interface LLMUsageShape {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly cachedPromptTokens: number;
  readonly uncachedPromptTokens: number;
  readonly cacheHitRate: number;
}

interface CacheAwareCompletionOptions {
  temperature?: number;
  promptCacheKey?: string;
  enablePromptCacheKey?: boolean;
  onUsage?: (usage: LLMUsageShape) => void;
}

const LlmAdviceSchema = z.object({
  verdict: z.enum(["recommended", "caution", "not_recommended"]),
  recommendedSize: z.preprocess(
    (v) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v),
    z.string().trim().optional(),
  ),
  summary: z.string().min(1),
  riskPoints: z
    .object({
      chest: z.preprocess(
        (v) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v),
        z.string().trim().optional(),
      ),
      shoulder: z.preprocess(
        (v) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v),
        z.string().trim().optional(),
      ),
      length: z.preprocess(
        (v) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v),
        z.string().trim().optional(),
      ),
      general: z.array(z.string()).default([]),
    })
    .default({ general: [] }),
  pitfallTips: z.array(z.string()).default([]),
});

function pickMeasurements(
  offer: Offer | undefined,
  item: ParsedUpperItem | undefined,
  recommendedSize: string | undefined,
): Record<string, number> | undefined {
  const rows =
    (offer?.kind === "product" ? offer.sizeChart?.rows : undefined) ?? item?.sizeChart ?? [];
  if (rows.length > 0) {
    const matched = recommendedSize
      ? rows.find((row) => row.label.toUpperCase() === recommendedSize.toUpperCase())
      : undefined;
    const chosen = matched ?? rows[0];
    if (chosen) {
      return chosen.measurements;
    }
  }
  if (!item) {
    return undefined;
  }
  const direct: Record<string, number> = {};
  if (item.garmentChestCm !== undefined) {
    direct.chestCm = item.garmentChestCm;
  }
  if (item.garmentShoulderCm !== undefined) {
    direct.shoulderWidthCm = item.garmentShoulderCm;
  }
  if (item.garmentLengthCm !== undefined) {
    direct.garmentLengthCm = item.garmentLengthCm;
  }
  if (item.sleeveLengthCm !== undefined) {
    direct.sleeveLengthCm = item.sleeveLengthCm;
  }
  return Object.keys(direct).length > 0 ? direct : undefined;
}

function analyzeRiskPoints(
  profile: ProfileView,
  measurements: Record<string, number> | undefined,
  fitStyle: string | undefined,
): { risks: FitRiskPoints; hasSevereRisk: boolean } {
  const body = profile.body;
  let chest: string | undefined;
  let shoulder: string | undefined;
  let length: string | undefined;
  const general: string[] = [];
  let hasSevereRisk = false;

  if (!body) {
    general.push("未完善个人身体档案（身高/体重/胸围/肩宽），尺码余量仅做基础参考。");
    return { risks: { general }, hasSevereRisk: false };
  }

  if (body.chestCm !== undefined && measurements?.chestCm !== undefined) {
    const margin = measurements.chestCm - body.chestCm;
    if (margin < 3) {
      chest = `胸围余量仅 ${margin.toFixed(1)} cm，可能偏紧或扣扣困难，建议考虑大一码。`;
      hasSevereRisk = true;
    } else if (margin < 6 && fitStyle !== "slim") {
      chest = `胸围余量 ${margin.toFixed(1)} cm，内搭厚衣时可能略紧。`;
    } else if (margin > 18 && fitStyle !== "oversized") {
      chest = `胸围余量 ${margin.toFixed(1)} cm，版型偏宽松，小骨架可能略显垮。`;
    } else {
      chest = `胸围余量 ${margin.toFixed(1)} cm，活动空间适中。`;
    }
  }

  if (body.shoulderWidthCm !== undefined && measurements?.shoulderWidthCm !== undefined) {
    const diff = measurements.shoulderWidthCm - body.shoulderWidthCm;
    if (diff < -1) {
      shoulder = `肩宽比个人肩宽窄 ${Math.abs(diff).toFixed(1)} cm，抬手可能紧绷或显溜肩。`;
      hasSevereRisk = true;
    } else if (diff > 6 && fitStyle !== "oversized") {
      shoulder = `肩宽宽出 ${diff.toFixed(1)} cm，预计呈落肩效果。`;
    } else {
      shoulder = `肩宽差 ${diff >= 0 ? "+" : ""}${diff.toFixed(1)} cm，肩线贴合度较好。`;
    }
  }

  if (measurements?.garmentLengthCm !== undefined) {
    const ratio = measurements.garmentLengthCm / body.heightCm;
    if (ratio < 0.34) {
      length = `衣长 ${measurements.garmentLengthCm} cm，对身高 ${body.heightCm} cm 偏短款，抬手易露腰。`;
    } else if (ratio > 0.46) {
      length = `衣长 ${measurements.garmentLengthCm} cm，对身高 ${body.heightCm} cm 偏长，建议注意比例搭配。`;
    } else {
      length = `衣长 ${measurements.garmentLengthCm} cm，与身高 ${body.heightCm} cm 比例协调。`;
    }
  }

  if (!measurements) {
    general.push("商品缺少具体衣长/胸围/肩宽实测值，建议核对详情页尺码表后下单。");
  }

  return { risks: { chest, shoulder, length, general }, hasSevereRisk };
}

function collectPitfallTips(history: HistoryView, brand: string | undefined): string[] {
  const tips: string[] = [];
  const relevant = brand
    ? history.feedback.filter((item) => item.brand === brand)
    : history.feedback;

  const tightCount = relevant.filter((f) => f.feedback === "偏小").length;
  const looseCount = relevant.filter((f) => f.feedback === "偏大").length;

  if (tightCount > 0) {
    tips.push(
      `${brand ? `历史购买 ${brand}` : "历史同类上衣"}中有 ${tightCount} 次“偏小”反馈，下单优先看实测胸围/肩宽，慎选压线尺码。`,
    );
  }
  if (looseCount > 0) {
    tips.push(
      `${brand ? `历史购买 ${brand}` : "历史同类上衣"}中有 ${looseCount} 次“偏大”反馈，若追求利落版型可考虑小一码。`,
    );
  }

  const latestPurchase = history.purchases[0];
  if (latestPurchase?.sizeLabel) {
    tips.push(
      `参考最近购买记录（${latestPurchase.title ?? "上衣"} ${latestPurchase.sizeLabel} 码），建议对比本次实测胸围与衣长。`,
    );
  }

  if (tips.length === 0) {
    tips.push("下单前建议重点核对平铺胸围（需至少预留 4cm 以上余量）与肩宽，并留意面料缩水率。");
  }
  return tips;
}

export async function generateUpperFitAdvice(options: {
  readonly llm?: LLMProvider;
  readonly profile: ProfileView;
  readonly history: HistoryView;
  readonly fitAdvice: FitAdvice;
  readonly offer?: Offer;
  readonly item?: ParsedUpperItem;
  readonly selectedSize?: string;
  readonly notes?: string;
  readonly enablePromptCacheKey?: boolean;
  readonly promptCacheKey?: string;
}): Promise<AdviseFitOutput> {
  const result = options.fitAdvice.result;
  const recommendedSize = options.selectedSize ?? result.pick?.value;
  const brand = options.offer?.kind === "product" ? options.offer.brand : options.item?.brand;
  const fitStyle =
    options.item?.fitStyle ??
    (options.offer?.kind === "product" && typeof options.offer.attributes.fit === "string"
      ? options.offer.attributes.fit
      : undefined);

  const measurements = pickMeasurements(options.offer, options.item, recommendedSize);
  const { risks, hasSevereRisk } = analyzeRiskPoints(options.profile, measurements, fitStyle);
  const pitfallTips = collectPitfallTips(options.history, brand);
  const prefix = buildStableUserPrefix(options.profile, options.history);
  const resolvedPromptCacheKey =
    options.promptCacheKey?.trim() ||
    (options.enablePromptCacheKey ? prefix.derivedPromptCacheKey : undefined);

  const verdict: AdviseFitOutput["verdict"] =
    result.score >= 0.72 && !hasSevereRisk
      ? "recommended"
      : result.score >= 0.45 && !hasSevereRisk
        ? "caution"
        : result.score === 0 && !measurements
          ? "caution"
          : hasSevereRisk || result.score < 0.45
            ? "not_recommended"
            : "caution";

  const deterministic = {
    score: result.score,
    confidence: result.confidence,
    pick: result.pick?.value,
    reasons: result.reasons.map((r) => r.message),
  };

  let capturedUsage: LLMUsageShape | undefined;

  if (options.llm) {
    try {
      const dynamicSuffix = canonicalJsonStringify({
        item: options.item ?? {
          title: options.offer?.title,
          brand,
          fitStyle,
        },
        selectedSize: options.selectedSize,
        deterministic,
        selectedMeasurements: measurements,
        ruleRisks: risks,
        rulePitfalls: pitfallTips,
        notes: options.notes,
      });
      const completionOptions: CacheAwareCompletionOptions = {
        temperature: 0.2,
        ...(resolvedPromptCacheKey
          ? { promptCacheKey: resolvedPromptCacheKey, enablePromptCacheKey: true }
          : {}),
        onUsage: (usage) => {
          capturedUsage = usage;
        },
      };
      const raw = await options.llm.complete(
        [
          {
            role: "system",
            content: prefix.systemPrompt,
          },
          {
            role: "user",
            content: prefix.userContextMessage,
          },
          {
            role: "user",
            content: dynamicSuffix,
          },
        ],
        completionOptions,
      );

      const parsed = parseLlmJson(raw, LlmAdviceSchema);
      if (parsed) {
        const cacheTelemetry: CacheTelemetry = {
          prefixHash: prefix.prefixHash,
          ...(resolvedPromptCacheKey ? { promptCacheKey: resolvedPromptCacheKey } : {}),
          ...(capturedUsage
            ? {
                promptTokens: capturedUsage.promptTokens,
                cachedPromptTokens: capturedUsage.cachedPromptTokens,
                uncachedPromptTokens: capturedUsage.uncachedPromptTokens,
                cacheHitRate: capturedUsage.cacheHitRate,
              }
            : {}),
        };
        return {
          mode: "llm",
          verdict: parsed.verdict,
          recommendedSize: parsed.recommendedSize ?? recommendedSize,
          summary: parsed.summary,
          riskPoints: parsed.riskPoints,
          pitfallTips: parsed.pitfallTips.length > 0 ? parsed.pitfallTips : pitfallTips,
          deterministic,
          cacheTelemetry,
        };
      }
    } catch {
      // LLM 异常时自动降级到纯规则拼装建议
    }
  }

  const sizeText = recommendedSize ? `推荐优先考虑 ${recommendedSize} 码` : "暂未匹配到明确推荐码";
  const verdictText =
    verdict === "recommended"
      ? "整体合身度较高，建议入手"
      : verdict === "caution"
        ? "存在部分尺寸不确定性或余量偏临界，建议谨慎核对后入手"
        : "关键部位余量不足或匹配度偏低，不建议直接下单";

  const summary = `${verdictText}（${sizeText}，确定性匹配分 ${(result.score * 100).toFixed(0)} 分）。`;

  return {
    mode: "rule_fallback",
    verdict,
    recommendedSize,
    summary,
    riskPoints: risks,
    pitfallTips,
    deterministic,
    cacheTelemetry: {
      prefixHash: prefix.prefixHash,
      ...(resolvedPromptCacheKey ? { promptCacheKey: resolvedPromptCacheKey } : {}),
      ...(capturedUsage
        ? {
            promptTokens: capturedUsage.promptTokens,
            cachedPromptTokens: capturedUsage.cachedPromptTokens,
            uncachedPromptTokens: capturedUsage.uncachedPromptTokens,
            cacheHitRate: capturedUsage.cacheHitRate,
          }
        : {}),
    },
  };
}
