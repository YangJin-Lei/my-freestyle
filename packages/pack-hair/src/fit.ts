import {
  type FitFeedbackRecord,
  type FitPick,
  type FitResult,
  type FitRuleSet,
  HistoryView,
  type Offer,
  type ProfileView,
  type PurchaseRecord,
} from "@freestyle/sdk";
import {
  HEAD_FACE_FIELDS,
  type HeadFaceFieldKey,
  parseHairAttributes,
  parseHeadFaceProfile,
} from "./contracts";
import { feedback as hairFeedback, isNegativeHairFeedback } from "./feedback";
import { evaluateDeterministicRules, FACE_SHAPE_LABEL, type RuleSignal } from "./rules";

export interface HairFitInput {
  readonly subject: ProfileView | { readonly head_face?: unknown };
  readonly offer: Offer;
  readonly history?: HistoryView;
}

interface MatchedFeedback {
  readonly record: FitFeedbackRecord;
  readonly weight: number;
  readonly reason: "offer_id" | "style_family" | "title_keyword" | "provider_or_shop";
  readonly bias: number;
}

const STYLE_TOKENS = [
  "波波头",
  "一刀切",
  "锁骨发",
  "空气刘海",
  "八字刘海",
  "法式刘海",
  "齐刘海",
  "斜刘海",
  "侧分",
  "高层次",
  "羊毛卷",
  "水波纹",
  "蛋卷头",
  "狼尾",
  "寸头",
  "短发",
  "中长发",
  "长发",
  "直发",
  "卷发",
  "微卷",
  "bob",
  "pixie",
  "mullet",
] as const;

const FEEDBACK_TIPS: Record<string, string> = {
  显脸大: "针对历史「显脸大」反馈：建议保留颧骨至下颌两侧修饰碎发，并提升顶部蓬松度",
  贴头皮: "针对历史「贴头皮」反馈：建议配合发根蓬松处理或选择轻盈中高层次剪裁",
  显发量少: "针对历史「显发量少」反馈：建议避免过度打薄发尾，保留底部厚实轮廓",
  难打理: "针对历史「难打理」反馈：建议适当降低层次落差或选择自然免烫塑形款式",
};

const ATTRIBUTE_LABELS: Record<string, string> = {
  length: "发型长度",
  bangs: "刘海设计",
  layering: "层次感",
  volume: "蓬松度",
  maintenanceDifficulty: "日常打理难度",
};

const FIELD_LABEL_MAP: Record<HeadFaceFieldKey, string> = Object.fromEntries(
  HEAD_FACE_FIELDS.map((field) => [field.key, field.label]),
) as Record<HeadFaceFieldKey, string>;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

function offerBrandOrProvider(offer: Offer): string | undefined {
  return offer.kind === "product" ? offer.brand : offer.provider;
}

function offerShop(offer: Offer): string | undefined {
  return offer.kind === "product" ? offer.shop : undefined;
}

function extractStyleTokens(text: string | undefined): Set<string> {
  if (!text) {
    return new Set();
  }
  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (const token of STYLE_TOKENS) {
    if (lower.includes(token)) {
      found.add(token);
    }
  }
  return found;
}

function matchSimilarHairFeedback(
  history: HistoryView | undefined,
  offer: Offer,
  styleFamily: string | undefined,
): MatchedFeedback[] {
  if (!history || history.feedback.length === 0) {
    return [];
  }

  const purchaseById = new Map<string, PurchaseRecord>(
    history.purchases.map((purchase) => [purchase.id, purchase]),
  );
  const offerTokens = extractStyleTokens(offer.title);
  const offerBrand = offerBrandOrProvider(offer);
  const shop = offerShop(offer);
  const normalizedFamily = styleFamily?.trim().toLowerCase();

  const matches: MatchedFeedback[] = [];
  for (const record of history.feedback) {
    const purchase = purchaseById.get(record.purchaseId);
    const category = record.category || purchase?.category;
    if (category !== "hair") {
      continue;
    }

    let matchReason: MatchedFeedback["reason"] | undefined;
    let weight = 0;

    if (record.offerId === offer.id) {
      matchReason = "offer_id";
      weight = 1;
    } else if (
      normalizedFamily &&
      [purchase?.sizeLabel, purchase?.title, record.comment].some((candidate) =>
        candidate?.toLowerCase().includes(normalizedFamily),
      )
    ) {
      matchReason = "style_family";
      weight = 0.85;
    } else {
      const purchaseTokens = extractStyleTokens(purchase?.title);
      const hasSharedToken = [...offerTokens].some((token) => purchaseTokens.has(token));
      if (hasSharedToken) {
        matchReason = "title_keyword";
        weight = 0.75;
      } else if (
        (offerBrand && (record.brand === offerBrand || purchase?.brand === offerBrand)) ||
        (shop && record.shop === shop)
      ) {
        matchReason = "provider_or_shop";
        weight = 0.6;
      }
    }

    if (!matchReason) {
      continue;
    }

    matches.push({
      record,
      weight,
      reason: matchReason,
      bias: hairFeedback.bias(record.feedback),
    });
  }

  return matches;
}

function summarizeHistory(matches: readonly MatchedFeedback[]): {
  readonly scoreDelta: number;
  readonly confidenceBoost: number;
  readonly negativeTags: readonly string[];
  readonly positiveCount: number;
  readonly tips: readonly string[];
} {
  if (matches.length === 0) {
    return {
      scoreDelta: 0,
      confidenceBoost: 0,
      negativeTags: [],
      positiveCount: 0,
      tips: [],
    };
  }

  let negativeWeightSum = 0;
  let positiveWeightSum = 0;
  let totalWeight = 0;
  let positiveCount = 0;
  const negativeTags = new Set<string>();
  const tips: string[] = [];

  for (const match of matches) {
    totalWeight += match.weight;
    if (isNegativeHairFeedback(match.record.feedback)) {
      const severity = Math.abs(match.bias);
      negativeWeightSum += match.weight * severity;
      negativeTags.add(match.record.feedback);
      const tip = FEEDBACK_TIPS[match.record.feedback];
      if (tip && !tips.includes(tip)) {
        tips.push(tip);
      }
    } else if (match.record.feedback === "合适") {
      positiveWeightSum += match.weight;
      positiveCount += 1;
    }
  }

  const penalty =
    negativeWeightSum > 0
      ? Math.min(0.32, (negativeWeightSum / (negativeWeightSum + 1.5)) * 0.36)
      : 0;
  const boost =
    positiveWeightSum > 0 && negativeWeightSum === 0
      ? Math.min(0.06, (positiveWeightSum / (positiveWeightSum + 2)) * 0.08)
      : 0;
  const confidenceBoost = Math.min(0.08, (totalWeight / (totalWeight + 2)) * 0.08);

  return {
    scoreDelta: round3(boost - penalty),
    confidenceBoost: round3(confidenceBoost),
    negativeTags: [...negativeTags],
    positiveCount,
    tips,
  };
}

function buildPick(score: number, profileCompleteness: number): FitPick {
  if (profileCompleteness === 0) {
    return {
      kind: "style_fit",
      label: "档案不足（中性降级参考）",
      value: "uncertain",
    };
  }
  if (score >= 0.72) {
    return {
      kind: "style_fit",
      label: "高度适配，推荐尝试",
      value: "recommended",
    };
  }
  if (score >= 0.48) {
    return {
      kind: "style_fit",
      label: "基本可行，建议微调细节",
      value: "adjustable",
    };
  }
  return {
    kind: "style_fit",
    label: "存在明显冲突，暂不推荐",
    value: "not_recommended",
  };
}

function toReason(signal: RuleSignal): FitResult["reasons"][number] {
  const prefix =
    signal.category === "bonus"
      ? "【加分项】"
      : signal.category === "risk"
        ? "【风险提示】"
        : "【微调建议】";
  return {
    code: signal.code,
    message: `${prefix}${signal.message}`,
    detail: {
      category: signal.category,
      dimension: signal.dimension,
      delta: signal.delta,
    },
  };
}

/**
 * 纯函数确定性发型适配评分引擎：
 * 结合头脸档案、发型结构化属性与同类发型历史反馈，输出可解释评分、置信度、风险告警与微调建议。
 */
export function evaluateHairFit(input: HairFitInput): FitResult {
  const parsedProfile = parseHeadFaceProfile(input.subject.head_face);
  const parsedAttr = parseHairAttributes(input.offer.attributes);
  const rules = evaluateDeterministicRules(parsedProfile.profile, parsedAttr.attributes);

  const matchedHistory = matchSimilarHairFeedback(
    input.history,
    input.offer,
    parsedAttr.attributes.styleFamily,
  );
  const historySummary = summarizeHistory(matchedHistory);

  const BASE_SCORE = 0.6;
  const score = round3(clamp01(BASE_SCORE + rules.delta + historySummary.scoreDelta));

  const maxProfileConfidence = 0.75;
  const profileContribution = maxProfileConfidence * parsedProfile.completeness;
  const attrContribution = 0.1 * parsedAttr.completeness;
  const confidence = round3(
    clamp01(0.05 + profileContribution + attrContribution + historySummary.confidenceBoost),
  );
  const missingConfidenceImpact = round3(maxProfileConfidence * (1 - parsedProfile.completeness));

  const faceLabel = parsedProfile.profile.faceShape
    ? FACE_SHAPE_LABEL[parsedProfile.profile.faceShape]
    : "未指定脸型";

  const reasons: FitResult["reasons"] = [
    {
      code: "hair.summary",
      message: `${faceLabel}评估「${input.offer.title}」：命中 ${rules.bonuses.length} 项加分、${rules.risks.length} 项风险提示（适配分 ${score.toFixed(2)}，置信度 ${confidence.toFixed(2)}）`,
      detail: {
        faceShape: parsedProfile.profile.faceShape,
        score,
        confidence,
        bonusCount: rules.bonuses.length,
        riskCount: rules.risks.length,
        matchedHistoryCount: matchedHistory.length,
      },
    },
    ...rules.bonuses.map(toReason),
    ...rules.risks.map(toReason),
  ];

  if (matchedHistory.length > 0 && historySummary.negativeTags.length > 0) {
    reasons.push({
      code: "hair.history_negative_penalty",
      message: `【历史反馈降权】参考 ${matchedHistory.length} 条同类发型反馈（含「${historySummary.negativeTags.join("、")}」），适配分下调 ${Math.abs(historySummary.scoreDelta).toFixed(2)}`,
      detail: {
        sampleSize: matchedHistory.length,
        negativeTags: historySummary.negativeTags,
        scoreDelta: historySummary.scoreDelta,
        matchReasons: matchedHistory.map((item) => item.reason),
      },
    });
  } else if (matchedHistory.length > 0 && historySummary.positiveCount > 0) {
    reasons.push({
      code: "hair.history_positive_boost",
      message: `【历史反馈加权】参考 ${historySummary.positiveCount} 条同类发型「合适」反馈，适配分提升 ${historySummary.scoreDelta.toFixed(2)}`,
      detail: {
        sampleSize: matchedHistory.length,
        scoreDelta: historySummary.scoreDelta,
      },
    });
  }

  const seenTips = new Set<string>();
  for (const tipSignal of rules.tips) {
    if (!seenTips.has(tipSignal.message)) {
      seenTips.add(tipSignal.message);
      reasons.push(toReason(tipSignal));
    }
  }
  for (const [index, feedbackTip] of historySummary.tips.entries()) {
    if (!seenTips.has(feedbackTip)) {
      seenTips.add(feedbackTip);
      reasons.push({
        code: `hair.tip.history_${index + 1}`,
        message: `【微调建议】${feedbackTip}`,
        detail: { category: "tip", dimension: "history", delta: 0 },
      });
    }
  }

  if (parsedProfile.missingFields.length > 0) {
    const missingLabels = parsedProfile.missingFields.map((key) => FIELD_LABEL_MAP[key]);
    const isCompletelyEmpty = parsedProfile.presentFields.length === 0;
    reasons.push({
      code: isCompletelyEmpty ? "hair.profile_empty_degraded" : "hair.profile_partial_degraded",
      message: isCompletelyEmpty
        ? `【档案降级】head_face 档案为空（缺失：${missingLabels.join("、")}），置信度降低 ${missingConfidenceImpact.toFixed(2)}，已按中性基准降级输出`
        : `【档案降级】head_face 档案缺失 ${missingLabels.join("、")}，置信度降低 ${missingConfidenceImpact.toFixed(2)}，结论仅参考已填写维度`,
      detail: {
        missingFields: parsedProfile.missingFields,
        missingLabels,
        invalidFields: parsedProfile.invalidFields,
        completeness: parsedProfile.completeness,
        confidenceImpact: -missingConfidenceImpact,
      },
    });
  }

  if (parsedAttr.missingKeys.length > 0) {
    const missingAttrLabels = parsedAttr.missingKeys.map((key) => ATTRIBUTE_LABELS[key] ?? key);
    reasons.push({
      code: "hair.attributes_partial",
      message: `【属性降级】发型缺少 ${missingAttrLabels.join("、")} 描述，部分规则未参与评分`,
      detail: {
        missingAttributes: parsedAttr.missingKeys,
        completeness: parsedAttr.completeness,
      },
    });
  }

  return {
    score,
    confidence,
    pick: buildPick(score, parsedProfile.completeness),
    reasons,
    sampleSize: matchedHistory.length,
  };
}

export const fit: FitRuleSet = {
  evaluate: async (ctx, subject, offer) => {
    let history: HistoryView | undefined;
    try {
      const rawHistory = await ctx.call("history.list", { category: "hair" });
      const parsed = HistoryView.safeParse(rawHistory);
      if (parsed.success) {
        history = parsed.data;
      }
    } catch {
      // 允许无 history 模块的轻量运行时或单测上下文安全降级。
      history = undefined;
    }
    return evaluateHairFit({ subject, offer, history });
  },
};
