import type {
  BrandFeedbackSample,
  CurrencyPriceStats,
  PriceSnapshot,
  ValueReason,
  ValueScoreInput,
  ValueScoreOutput,
  ValueVerdict,
} from "./schema";

interface CategoryBenchmark {
  readonly defaultUses: number;
  readonly benchmarkCpwCny: number;
  readonly unitLabel: string;
}

const CATEGORY_BENCHMARKS: Readonly<Record<string, CategoryBenchmark>> = {
  footwear: { defaultUses: 60, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  shoes: { defaultUses: 60, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  outerwear: { defaultUses: 50, benchmarkCpwCny: 12, unitLabel: "次穿着" },
  bottom: { defaultUses: 45, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  pants: { defaultUses: 45, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  trousers: { defaultUses: 45, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  apparel: { defaultUses: 30, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  top: { defaultUses: 30, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  shirt: { defaultUses: 30, benchmarkCpwCny: 8, unitLabel: "次穿着" },
  dress: { defaultUses: 18, benchmarkCpwCny: 15, unitLabel: "次穿着" },
  accessory: { defaultUses: 40, benchmarkCpwCny: 6, unitLabel: "次穿着" },
  bag: { defaultUses: 60, benchmarkCpwCny: 10, unitLabel: "次背戴" },
  hair: { defaultUses: 45, benchmarkCpwCny: 6, unitLabel: "天维持" },
  service: { defaultUses: 30, benchmarkCpwCny: 10, unitLabel: "天有效" },
};

const DEFAULT_BENCHMARK: CategoryBenchmark = {
  defaultUses: 30,
  benchmarkCpwCny: 10,
  unitLabel: "次使用",
};

const CURRENCY_TO_CNY: Readonly<Record<string, number>> = {
  CNY: 1,
  RMB: 1,
  USD: 7.2,
  EUR: 7.8,
  GBP: 9.1,
  HKD: 0.92,
  JPY: 0.048,
};

const NEGATIVE_FEEDBACK_TOKENS = [
  "偏小",
  "偏大",
  "偏紧",
  "偏松",
  "不合身",
  "磨脚",
  "顶脚",
  "太短",
  "太长",
];
const POSITIVE_FEEDBACK_TOKENS = ["合身", "刚好", "正好", "合适", "标准", "舒适"];

export const SCORE_WEIGHTS = {
  cpw: 0.45,
  pricePosition: 0.25,
  fitAlignment: 0.3,
} as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computePercentile(price: number, minPrice: number, maxPrice: number): number {
  if (maxPrice <= minPrice) {
    if (price < minPrice) {
      return 0;
    }
    if (price > maxPrice) {
      return 100;
    }
    return 50;
  }
  return round1(clamp(((price - minPrice) / (maxPrice - minPrice)) * 100, 0, 100));
}

export function summarizeSnapshots(
  snapshots: readonly PriceSnapshot[],
  options?: { currency?: string; currentPrice?: number },
): {
  primary?: CurrencyPriceStats;
  mixedCurrencies: boolean;
  byCurrency: Record<string, CurrencyPriceStats>;
} {
  const grouped = new Map<string, PriceSnapshot[]>();
  for (const snapshot of snapshots) {
    const bucket = grouped.get(snapshot.currency);
    if (bucket) {
      bucket.push(snapshot);
    } else {
      grouped.set(snapshot.currency, [snapshot]);
    }
  }

  const byCurrency: Record<string, CurrencyPriceStats> = {};
  for (const [currency, items] of grouped) {
    const prices = items.map((item) => item.priceAmount);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    const avgPrice = round2(prices.reduce((sum, item) => sum + item, 0) / items.length);
    const latestPrice = items[0]?.priceAmount ?? minPrice;
    const targetPrice = options?.currentPrice ?? latestPrice;
    byCurrency[currency] = {
      currency,
      sampleCount: items.length,
      minPrice,
      maxPrice,
      avgPrice,
      latestPrice,
      currentPercentile: computePercentile(targetPrice, minPrice, maxPrice),
    };
  }

  const primaryCurrency = options?.currency ?? snapshots[0]?.currency;
  const primary = primaryCurrency ? byCurrency[primaryCurrency] : undefined;
  return {
    primary,
    mixedCurrencies: grouped.size > 1,
    byCurrency,
  };
}

export function deriveBrandSatisfaction(
  samples: readonly BrandFeedbackSample[] | undefined,
): number | undefined {
  if (!samples || samples.length === 0) {
    return undefined;
  }
  let total = 0;
  for (const sample of samples) {
    if (sample.bias !== undefined) {
      total += clamp(1 - Math.abs(sample.bias) * 0.75, 0.2, 1);
      continue;
    }
    const text = sample.feedback;
    if (POSITIVE_FEEDBACK_TOKENS.some((token) => text.includes(token))) {
      total += 0.95;
    } else if (NEGATIVE_FEEDBACK_TOKENS.some((token) => text.includes(token))) {
      total += 0.3;
    } else {
      total += 0.65;
    }
  }
  return round2(total / samples.length);
}

function resolveCategoryBenchmark(category: string): CategoryBenchmark {
  const normalized = category.trim().toLowerCase();
  return CATEGORY_BENCHMARKS[normalized] ?? DEFAULT_BENCHMARK;
}

function computePricePosition(
  priceAmount: number,
  currency: string,
  snapshots: readonly PriceSnapshot[],
): {
  score: number;
  history: ValueScoreOutput["breakdown"]["history"];
  reason: ValueReason;
} {
  if (snapshots.length === 0) {
    return {
      score: 50,
      history: { sampleCount: 0, currency },
      reason: {
        code: "value.history_missing",
        message: "无同款同币种历史价格快照，价格位置分按中性基准（50分）降级估算",
      },
    };
  }

  const { primary } = summarizeSnapshots(snapshots, { currency, currentPrice: priceAmount });
  if (!primary) {
    return {
      score: 50,
      history: { sampleCount: 0, currency },
      reason: {
        code: "value.history_missing",
        message: "无同款同币种历史价格快照，价格位置分按中性基准（50分）降级估算",
      },
    };
  }

  let score: number;
  if (primary.maxPrice > primary.minPrice) {
    if (priceAmount < primary.minPrice) {
      score = 100;
    } else if (priceAmount === primary.minPrice) {
      score = 95;
    } else {
      score = round1(clamp(95 - primary.currentPercentile * 0.8, 15, 95));
    }
  } else if (priceAmount < primary.minPrice) {
    score = 90;
  } else if (priceAmount === primary.minPrice) {
    score = 65;
  } else {
    const ratioOver = (priceAmount - primary.minPrice) / Math.max(primary.minPrice, 1);
    score = round1(clamp(65 - ratioOver * 50, 20, 65));
  }

  const positionDesc =
    priceAmount < primary.minPrice
      ? "低于历史最低价"
      : primary.currentPercentile <= 25
        ? "处于历史低位区间"
        : primary.currentPercentile <= 70
          ? "处于历史中位区间"
          : "处于历史高位区间";

  return {
    score,
    history: primary,
    reason: {
      code: "value.price_position",
      message: `参考 ${primary.sampleCount} 条历史快照（${primary.minPrice}~${primary.maxPrice} ${currency}），当前价位百分位 ${primary.currentPercentile}%，${positionDesc}`,
      detail: primary,
    },
  };
}

function determineVerdict(totalScore: number, fitRiskHigh: boolean): ValueVerdict {
  if (fitRiskHigh) {
    return totalScore >= 45 ? "fair" : "poor";
  }
  if (totalScore >= 80) {
    return "great_value";
  }
  if (totalScore >= 65) {
    return "good_value";
  }
  if (totalScore >= 45) {
    return "fair";
  }
  return "poor";
}

export function evaluateValueScore(
  input: ValueScoreInput,
  sameCurrencySnapshots: readonly PriceSnapshot[],
): ValueScoreOutput {
  const benchmark = resolveCategoryBenchmark(input.category);
  const expectedUses = input.expectedUses ?? input.maintenanceDays ?? benchmark.defaultUses;
  const nominalCpw = round2(input.priceAmount / expectedUses);

  const brandSatisfaction = input.brandSatisfaction ?? deriveBrandSatisfaction(input.brandFeedback);
  const hasFitScore = input.fitScore !== undefined;
  const hasBrandSatisfaction = brandSatisfaction !== undefined;
  const fitRiskHigh =
    (input.fitScore !== undefined && input.fitScore < 0.55) ||
    (brandSatisfaction !== undefined && brandSatisfaction < 0.5);

  let retention = 1;
  if (input.fitScore !== undefined && input.fitScore < 0.55) {
    retention *= clamp(0.35 + input.fitScore * 0.9, 0.35, 1);
  }
  if (brandSatisfaction !== undefined && brandSatisfaction < 0.5) {
    retention *= clamp(0.5 + brandSatisfaction, 0.5, 1);
  }

  const effectiveUses = round2(Math.max(1, expectedUses * retention));
  const effectiveCpw = round2(input.priceAmount / effectiveUses);

  const fxToCny = CURRENCY_TO_CNY[input.currency] ?? 1;
  const referenceCpwLocal = (benchmark.benchmarkCpwCny * 2) / fxToCny;
  const cpwScore =
    input.priceAmount === 0
      ? 100
      : round1(clamp(100 / (1 + (effectiveCpw / referenceCpwLocal) ** 1.2), 0, 100));

  const pricePosition = computePricePosition(
    input.priceAmount,
    input.currency,
    sameCurrencySnapshots,
  );

  let fitAlignmentScore: number;
  const reasons: ValueReason[] = [
    {
      code: "value.cpw",
      message: `按预期 ${expectedUses} ${benchmark.unitLabel}测算，名义单次成本 ${nominalCpw} ${input.currency}/${benchmark.unitLabel}（CPW 分 ${cpwScore}）`,
      detail: {
        nominalCpw,
        effectiveCpw,
        expectedUses,
        effectiveUses,
        unitLabel: benchmark.unitLabel,
      },
    },
    pricePosition.reason,
  ];

  if (hasFitScore || hasBrandSatisfaction) {
    const confidenceWeight = 0.4 + 0.6 * (input.fitConfidence ?? 1);
    const fitComponent =
      input.fitScore !== undefined
        ? input.fitScore * 100 * confidenceWeight + 60 * (1 - confidenceWeight)
        : undefined;
    const brandComponent = brandSatisfaction !== undefined ? brandSatisfaction * 100 : undefined;

    if (fitComponent !== undefined && brandComponent !== undefined) {
      fitAlignmentScore = round1(0.7 * fitComponent + 0.3 * brandComponent);
    } else if (fitComponent !== undefined) {
      fitAlignmentScore = round1(fitComponent);
    } else {
      fitAlignmentScore = round1(0.5 * 60 + 0.5 * (brandComponent ?? 60));
    }

    if (fitRiskHigh) {
      reasons.push({
        code: "value.fit_risk_idle_penalty",
        message: `合身风险较高：便宜但不合身会导致闲置拉高 CPW（有效使用折算为 ${effectiveUses} ${benchmark.unitLabel}，实际单次成本升至 ${effectiveCpw} ${input.currency}）`,
        detail: {
          fitScore: input.fitScore,
          fitConfidence: input.fitConfidence,
          brandSatisfaction,
          retention: round2(retention),
          nominalCpw,
          effectiveCpw,
        },
      });
    } else {
      reasons.push({
        code: "value.fit_alignment",
        message: `合身度与品牌满意度支撑实际穿着利用率（合身加权分 ${fitAlignmentScore}）`,
        detail: {
          fitScore: input.fitScore,
          fitConfidence: input.fitConfidence,
          brandSatisfaction,
        },
      });
    }
  } else if (input.fitConfidence !== undefined) {
    fitAlignmentScore = round1(clamp(50 + (input.fitConfidence - 0.5) * 30, 35, 65));
    reasons.push({
      code: "value.fit_confidence_only",
      message: `仅提供合身置信度（${round2(input.fitConfidence)}），合身加权按保守基准（${fitAlignmentScore}分）估算`,
      detail: { fitConfidence: input.fitConfidence },
    });
  } else {
    fitAlignmentScore = 60;
    reasons.push({
      code: "value.fit_neutral",
      message: "未传入合身度或品牌历史反馈，合身加权按中性基准（60分）估算",
    });
  }

  const totalScore = round1(
    clamp(
      SCORE_WEIGHTS.cpw * cpwScore +
        SCORE_WEIGHTS.pricePosition * pricePosition.score +
        SCORE_WEIGHTS.fitAlignment * fitAlignmentScore,
      0,
      100,
    ),
  );

  return {
    score: totalScore,
    verdict: determineVerdict(totalScore, fitRiskHigh),
    currency: input.currency,
    priceAmount: input.priceAmount,
    breakdown: {
      cpwScore,
      cpwWeight: SCORE_WEIGHTS.cpw,
      pricePositionScore: pricePosition.score,
      pricePositionWeight: SCORE_WEIGHTS.pricePosition,
      fitAlignmentScore,
      fitAlignmentWeight: SCORE_WEIGHTS.fitAlignment,
      nominalCpw,
      effectiveCpw,
      expectedUses,
      effectiveUses,
      unitLabel: benchmark.unitLabel,
      fitRiskHigh,
      history: pricePosition.history,
    },
    reasons,
  };
}
