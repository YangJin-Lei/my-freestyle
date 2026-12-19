import type { ImageGenerator, ImageRequest } from "@freestyle/sdk";

export const DEFAULT_USD_TO_CNY = 6.68;

export const INPUT_IMAGE_USD_MIN = 0.005;
export const INPUT_IMAGE_USD_MAX = 0.01;
const OPENROUTER_THIRD_REFERENCE_BUFFER_USD = 0.006;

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

export interface Resolution {
  readonly width: number;
  readonly height: number;
}

export interface PricingTierRule {
  readonly id: string;
  /** 匹配 provider id / flavor（小写子串或精确匹配） */
  readonly providerPattern?: string;
  /** 匹配 model 名称（正则或子串，不区分大小写） */
  readonly modelPattern: RegExp;
  /** 可选质量档位（例如 low / medium / high / x-high / max） */
  readonly quality?: string;
  /** 可选最大长边像素上限（含），用于区分 0.5K/1K/2K/4K 或方图/竖图档位 */
  readonly maxLongEdge?: number;
  /** 是否要求非方图（例如 1024x1536 / 9:16） */
  readonly nonSquareOnly?: boolean;
  /** 免费额度模型不额外叠加多图输入费用 */
  readonly freeTier?: boolean;
  readonly costUsd: CostRangeUsd;
  readonly note: string;
}

export interface CostEstimationInput {
  readonly provider?: string;
  readonly model?: string;
  readonly quality?: string;
  readonly width?: number;
  readonly height?: number;
  readonly referenceImageCount?: number;
  readonly cacheHit?: boolean;
  readonly usdToCny?: number;
  readonly generator?: Pick<ImageGenerator, "id" | "model" | "estimateCost">;
  readonly overrides?: readonly PricingTierRule[];
}

export interface CostEstimationResult {
  readonly resolution: Resolution;
  readonly estimatedCostUsd: CostRangeUsd;
  readonly estimatedCostCny: CostRangeCny;
  readonly usdToCny: number;
  readonly currencyDisplay: string;
  readonly costBreakdown: CostBreakdown;
  readonly matchedRuleId: string;
  readonly note: string;
}

export const DEFAULT_IMAGE_RESOLUTION: Resolution = {
  width: 1024,
  height: 1536,
};

/**
 * 内置静态单次生图参考价表（USD / image），覆盖 OpenAI gpt-image-2.6/2.5/1、Gemini Nano Banana、Cloudflare Workers AI。
 * 可通过传入 overrides 进行静态或配置级覆盖。
 */
export const DEFAULT_IMAGE_PRICING_TABLE: readonly PricingTierRule[] = [
  // OpenAI GPT-Image 2.6 系列（sunburst / flare）按质量档位精确匹配 + 默认区间兜底
  {
    id: "openai:gpt-image-2.6:low",
    modelPattern: /gpt-image-2\.6-(?:sunburst|flare)/i,
    quality: "low",
    costUsd: { min: 0.025, max: 0.025 },
    note: "OpenAI gpt-image-2.6（low 档）",
  },
  {
    id: "openai:gpt-image-2.6:medium",
    modelPattern: /gpt-image-2\.6-(?:sunburst|flare)/i,
    quality: "medium",
    costUsd: { min: 0.043, max: 0.043 },
    note: "OpenAI gpt-image-2.6（medium 档）",
  },
  {
    id: "openai:gpt-image-2.6:high",
    modelPattern: /gpt-image-2\.6-(?:sunburst|flare)/i,
    quality: "high",
    costUsd: { min: 0.053, max: 0.053 },
    note: "OpenAI gpt-image-2.6（high 档）",
  },
  {
    id: "openai:gpt-image-2.6:x-high",
    modelPattern: /gpt-image-2\.6-(?:sunburst|flare)/i,
    quality: "x-high",
    costUsd: { min: 0.094, max: 0.094 },
    note: "OpenAI gpt-image-2.6（x-high 档）",
  },
  {
    id: "openai:gpt-image-2.6:max",
    modelPattern: /gpt-image-2\.6-(?:sunburst|flare)/i,
    quality: "max",
    costUsd: { min: 0.211, max: 0.211 },
    note: "OpenAI gpt-image-2.6（max 档）",
  },
  {
    id: "openai:gpt-image-2.6-sunburst:range",
    modelPattern: /gpt-image-2\.6-sunburst/i,
    costUsd: { min: 0.025, max: 0.211 },
    note: "OpenAI gpt-image-2.6-sunburst（low~max 档）",
  },
  {
    id: "openai:gpt-image-2.6-flare:range",
    modelPattern: /gpt-image-2\.6-flare/i,
    costUsd: { min: 0.025, max: 0.211 },
    note: "OpenAI gpt-image-2.6-flare（low~max 档）",
  },

  // OpenAI GPT-Image 2.5 系列（sunburst / flare）
  {
    id: "openai:gpt-image-2.5:low",
    modelPattern: /gpt-image-2\.5-(?:sunburst|flare)/i,
    quality: "low",
    costUsd: { min: 0.006, max: 0.006 },
    note: "OpenAI gpt-image-2.5（low 档）",
  },
  {
    id: "openai:gpt-image-2.5:medium",
    modelPattern: /gpt-image-2\.5-(?:sunburst|flare)/i,
    quality: "medium",
    costUsd: { min: 0.013, max: 0.013 },
    note: "OpenAI gpt-image-2.5（medium 档）",
  },
  {
    id: "openai:gpt-image-2.5:high",
    modelPattern: /gpt-image-2\.5-(?:sunburst|flare)/i,
    quality: "high",
    costUsd: { min: 0.053, max: 0.053 },
    note: "OpenAI gpt-image-2.5（high 档）",
  },
  {
    id: "openai:gpt-image-2.5-sunburst:range",
    modelPattern: /gpt-image-2\.5-sunburst/i,
    costUsd: { min: 0.006, max: 0.053 },
    note: "OpenAI gpt-image-2.5-sunburst（low~high 档）",
  },
  {
    id: "openai:gpt-image-2.5-flare:range",
    modelPattern: /gpt-image-2\.5-flare/i,
    costUsd: { min: 0.006, max: 0.053 },
    note: "OpenAI gpt-image-2.5-flare（low~high 档）",
  },

  // OpenAI GPT-Image 1 / 1.5 / mini 系列
  {
    id: "openai:gpt-image-1-mini:non-square",
    modelPattern: /gpt-image-1-mini/i,
    nonSquareOnly: true,
    costUsd: { min: 0.006, max: 0.052 },
    note: "OpenAI gpt-image-1-mini（竖图/横图 low~high 档）",
  },
  {
    id: "openai:gpt-image-1-mini:square",
    modelPattern: /gpt-image-1-mini/i,
    costUsd: { min: 0.005, max: 0.036 },
    note: "OpenAI gpt-image-1-mini（1024x1024 low~high 档）",
  },
  {
    id: "openai:gpt-image:non-square",
    modelPattern: /gpt-image(?:-1(?:\.5)?)?/i,
    nonSquareOnly: true,
    costUsd: { min: 0.016, max: 0.25 },
    note: "OpenAI gpt-image（竖图/横图 low~high 档）",
  },
  {
    id: "openai:gpt-image:square",
    modelPattern: /gpt-image(?:-1(?:\.5)?)?/i,
    costUsd: { min: 0.011, max: 0.167 },
    note: "OpenAI gpt-image（1024x1024 low~high 档）",
  },
  {
    id: "openai:dall-e-3:non-square",
    modelPattern: /dall-e-3/i,
    nonSquareOnly: true,
    costUsd: { min: 0.08, max: 0.12 },
    note: "OpenAI DALL-E 3（竖图/横图 standard~hd）",
  },
  {
    id: "openai:dall-e-3:square",
    modelPattern: /dall-e-3/i,
    costUsd: { min: 0.04, max: 0.08 },
    note: "OpenAI DALL-E 3（1024x1024 standard~hd）",
  },

  // Google Gemini Nano Banana 系列
  {
    id: "gemini:nano-banana-pro:2k",
    modelPattern: /(?:gemini-3-pro-image|nano-banana-pro)/i,
    maxLongEdge: 2048,
    costUsd: { min: 0.134, max: 0.134 },
    note: "Gemini Nano Banana Pro（1K/2K 分辨率）",
  },
  {
    id: "gemini:nano-banana-pro:4k",
    modelPattern: /(?:gemini-3-pro-image|nano-banana-pro)/i,
    costUsd: { min: 0.24, max: 0.24 },
    note: "Gemini Nano Banana Pro（4K 分辨率）",
  },
  {
    id: "gemini:nano-banana-2:512",
    modelPattern: /(?:gemini-3\.1-flash-image|nano-banana-2)/i,
    maxLongEdge: 512,
    costUsd: { min: 0.045, max: 0.045 },
    note: "Gemini Nano Banana 2（0.5K 分辨率）",
  },
  {
    id: "gemini:nano-banana-2:1k",
    modelPattern: /(?:gemini-3\.1-flash-image|nano-banana-2)/i,
    maxLongEdge: 1024,
    costUsd: { min: 0.067, max: 0.067 },
    note: "Gemini Nano Banana 2（1K 分辨率）",
  },
  {
    id: "gemini:nano-banana-2:2k",
    modelPattern: /(?:gemini-3\.1-flash-image|nano-banana-2)/i,
    maxLongEdge: 2048,
    costUsd: { min: 0.101, max: 0.101 },
    note: "Gemini Nano Banana 2（2K 分辨率）",
  },
  {
    id: "gemini:nano-banana-2:4k",
    modelPattern: /(?:gemini-3\.1-flash-image|nano-banana-2)/i,
    costUsd: { min: 0.151, max: 0.151 },
    note: "Gemini Nano Banana 2（4K 分辨率）",
  },
  {
    id: "openrouter:gemini:nano-banana-3:1k",
    providerPattern: "openrouter",
    modelPattern: /^(?:gemini-)?nano-banana-3$/i,
    maxLongEdge: 1024,
    // 1,120 output image tokens at $30/M, plus margin for text and thinking.
    costUsd: { min: 0.0336, max: 0.052 },
    note: "OpenRouter Gemini Nano Banana 3（1K 图像输出与文本推理缓冲）",
  },
  {
    id: "gemini:nano-banana-3:1k",
    modelPattern: /(?:gemini-nano-banana-3|nano-banana-3)/i,
    maxLongEdge: 1024,
    costUsd: { min: 0.067, max: 0.134 },
    note: "Gemini Nano Banana 3（1K 参考区间）",
  },
  {
    id: "gemini:nano-banana-3:2k",
    modelPattern: /(?:gemini-nano-banana-3|nano-banana-3)/i,
    maxLongEdge: 2048,
    costUsd: { min: 0.101, max: 0.134 },
    note: "Gemini Nano Banana 3（2K 参考区间）",
  },
  {
    id: "gemini:nano-banana-3:4k",
    modelPattern: /(?:gemini-nano-banana-3|nano-banana-3)/i,
    costUsd: { min: 0.151, max: 0.24 },
    note: "Gemini Nano Banana 3（4K 参考区间）",
  },
  {
    id: "gemini:nano-banana:standard",
    modelPattern: /(?:gemini-2\.5-flash-image|nano-banana|gemini-.*image)/i,
    maxLongEdge: 1024,
    costUsd: { min: 0.039, max: 0.039 },
    note: "Gemini Nano Banana（标准分辨率）",
  },
  {
    id: "gemini:nano-banana:high",
    modelPattern: /(?:gemini-2\.5-flash-image|nano-banana|gemini-.*image)/i,
    costUsd: { min: 0.039, max: 0.078 },
    note: "Gemini Nano Banana（高分辨率）",
  },

  // Cloudflare Workers AI 系列（每日免费 Neurons 额度内为 $0，超额按 Neurons 计费）
  {
    id: "cloudflare:flux-schnell:1k",
    modelPattern: /(?:flux-1-schnell|sdxl-lightning)/i,
    maxLongEdge: 1024,
    freeTier: true,
    costUsd: { min: 0, max: 0.004 },
    note: "Cloudflare Workers AI（免费额度 $0，超额约 $0.001~$0.004/张）",
  },
  {
    id: "cloudflare:flux-schnell:high",
    modelPattern: /(?:flux-1-schnell|sdxl-lightning)/i,
    freeTier: true,
    costUsd: { min: 0, max: 0.008 },
    note: "Cloudflare Workers AI 高分辨率（免费额度 $0，超额约 $0.008/张）",
  },
  {
    id: "cloudflare:workers-ai:1k",
    providerPattern: "cloudflare",
    modelPattern: /^@cf\//i,
    maxLongEdge: 1024,
    freeTier: true,
    costUsd: { min: 0, max: 0.015 },
    note: "Cloudflare Workers AI（免费额度 $0，超额按 Neurons 计费）",
  },
  {
    id: "cloudflare:workers-ai:high",
    modelPattern: /^@cf\//i,
    freeTier: true,
    costUsd: { min: 0, max: 0.025 },
    note: "Cloudflare Workers AI 高分辨率（免费额度 $0，超额按 Neurons 计费）",
  },

  // 其他常见预设兜底
  {
    id: "doubao:seedream",
    modelPattern: /seedream/i,
    costUsd: { min: 0.03, max: 0.05 },
    note: "豆包 Seedream 参考单价",
  },
  {
    id: "dashscope:wanx",
    modelPattern: /wanx/i,
    costUsd: { min: 0.02, max: 0.04 },
    note: "阿里通义万相参考单价",
  },
  {
    id: "hunyuan:image",
    modelPattern: /hunyuan-image/i,
    costUsd: { min: 0.02, max: 0.05 },
    note: "腾讯混元生图参考单价",
  },
];

export function resolveUsdToCny(explicitRate?: number): number {
  if (explicitRate !== undefined && Number.isFinite(explicitRate) && explicitRate > 0) {
    return explicitRate;
  }
  const envRaw = typeof process !== "undefined" ? process.env?.FREESTYLE_USD_TO_CNY : undefined;
  if (envRaw) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_USD_TO_CNY;
}

export function resolveResolution(width?: number, height?: number): Resolution {
  return {
    width: width && width > 0 ? Math.round(width) : DEFAULT_IMAGE_RESOLUTION.width,
    height: height && height > 0 ? Math.round(height) : DEFAULT_IMAGE_RESOLUTION.height,
  };
}

function roundUsd(value: number): number {
  return Math.max(0, Math.round(value * 10_000) / 10_000);
}

/**
 * 换算美元至人民币（保留 2 位小数）；正数金额至少保留 0.01 元，避免低价档位被四舍五入成 ¥0.00。
 */
export function convertUsdToCnyAmount(usd: number, rate: number): number {
  if (!Number.isFinite(usd) || usd <= 0) {
    return 0;
  }
  const cny = Math.round(usd * rate * 100) / 100;
  return Math.max(0.01, cny);
}

export function convertRangeToCny(usd: CostRangeUsd, rate: number): CostRangeCny {
  const min = convertUsdToCnyAmount(usd.min, rate);
  const max = Math.max(min, convertUsdToCnyAmount(usd.max, rate));
  return { min, max };
}

export function formatCurrencyDisplay(cny: CostRangeCny, cacheHit: boolean): string {
  if (cacheHit) {
    return "¥0.00（命中本地缓存）";
  }
  if (cny.min === 0 && cny.max === 0) {
    return "约 ¥0.00";
  }
  if (cny.min === cny.max) {
    return `约 ¥${cny.min.toFixed(2)}`;
  }
  return `约 ¥${cny.min.toFixed(2)} ~ ¥${cny.max.toFixed(2)}`;
}

function normalizeModelForPricing(model: string): string {
  return model.trim().replace(/^(?:openai|google)\//i, "");
}

function matchesRule(
  rule: PricingTierRule,
  provider: string,
  model: string,
  quality: string | undefined,
  resolution: Resolution,
): boolean {
  if (
    rule.providerPattern &&
    !provider.toLowerCase().includes(rule.providerPattern.toLowerCase())
  ) {
    return false;
  }
  const strippedModel = normalizeModelForPricing(model);
  if (!rule.modelPattern.test(model) && !rule.modelPattern.test(strippedModel)) {
    return false;
  }
  if (rule.quality !== undefined) {
    if (!quality || rule.quality.toLowerCase() !== quality.trim().toLowerCase()) {
      return false;
    }
  }
  const longEdge = Math.max(resolution.width, resolution.height);
  if (rule.maxLongEdge !== undefined && longEdge > rule.maxLongEdge) {
    return false;
  }
  if (rule.nonSquareOnly && resolution.width === resolution.height) {
    return false;
  }
  return true;
}

function resolveBaseOutputRule(
  input: CostEstimationInput,
  provider: string,
  model: string,
  resolution: Resolution,
): {
  readonly outputUsd: CostRangeUsd;
  readonly matchedRuleId: string;
  readonly note: string;
  readonly freeTier: boolean;
} {
  const rules = [...(input.overrides ?? []), ...DEFAULT_IMAGE_PRICING_TABLE];
  for (const rule of rules) {
    if (matchesRule(rule, provider, model, input.quality, resolution)) {
      return {
        outputUsd: rule.costUsd,
        matchedRuleId: rule.id,
        note: rule.note,
        freeTier: Boolean(rule.freeTier),
      };
    }
  }

  if (input.generator?.estimateCost) {
    const req: ImageRequest = {
      prompt: "",
      params: { width: resolution.width, height: resolution.height },
      tier: 1,
    };
    const est = input.generator.estimateCost(req);
    if (est.currency.toUpperCase() === "USD" && Number.isFinite(est.amount)) {
      const amount = roundUsd(est.amount);
      return {
        outputUsd: { min: amount, max: amount },
        matchedRuleId: "adapter_estimate",
        note: est.note ?? "由生图适配器返回预估单价",
        freeTier: amount === 0,
      };
    }
  }

  if (provider.toLowerCase().includes("cloudflare")) {
    return {
      outputUsd: { min: 0, max: 0.015 },
      matchedRuleId: "cloudflare:fallback",
      note: "Cloudflare Workers AI（免费额度 $0，超额按 Neurons 计费）",
      freeTier: true,
    };
  }

  return {
    outputUsd: { min: 0.02, max: 0.15 },
    matchedRuleId: "default:fallback",
    note: "未知模型默认估算区间（以实际服务商账单为准）",
    freeTier: false,
  };
}

export function estimateGenerationCost(input: CostEstimationInput): CostEstimationResult {
  const resolution = resolveResolution(input.width, input.height);
  const usdToCny = resolveUsdToCny(input.usdToCny);
  const refCount = Math.max(0, Math.floor(input.referenceImageCount ?? 0));

  if (input.cacheHit) {
    const zero: CostRangeUsd = { min: 0, max: 0 };
    return {
      resolution,
      estimatedCostUsd: zero,
      estimatedCostCny: zero,
      usdToCny,
      currencyDisplay: formatCurrencyDisplay(zero, true),
      costBreakdown: {
        referenceImageCount: refCount,
        outputUsd: zero,
        inputImagesUsd: zero,
      },
      matchedRuleId: "cache_hit",
      note: "命中本地 Spec 缓存，本次不会调用外部生图服务（$0）",
    };
  }

  const provider = input.provider ?? input.generator?.id ?? "";
  const model = input.model ?? input.generator?.model ?? "";
  const base = resolveBaseOutputRule(input, provider, model, resolution);
  // The third reference can exceed the standard per-image token allowance.
  const referenceBuffer =
    refCount === 3 && provider.toLowerCase().includes("openrouter")
      ? OPENROUTER_THIRD_REFERENCE_BUFFER_USD
      : 0;

  const inputImagesUsd: CostRangeUsd =
    refCount > 0 && !base.freeTier
      ? {
          min: roundUsd(refCount * INPUT_IMAGE_USD_MIN),
          max: roundUsd(refCount * INPUT_IMAGE_USD_MAX + referenceBuffer),
        }
      : { min: 0, max: 0 };

  const estimatedCostUsd: CostRangeUsd = {
    min: roundUsd(base.outputUsd.min + inputImagesUsd.min),
    max: roundUsd(base.outputUsd.max + inputImagesUsd.max),
  };
  const estimatedCostCny = convertRangeToCny(estimatedCostUsd, usdToCny);

  return {
    resolution,
    estimatedCostUsd,
    estimatedCostCny,
    usdToCny,
    currencyDisplay: formatCurrencyDisplay(estimatedCostCny, false),
    costBreakdown: {
      referenceImageCount: refCount,
      outputUsd: base.outputUsd,
      inputImagesUsd,
    },
    matchedRuleId: base.matchedRuleId,
    note: refCount > 0 && !base.freeTier ? `${base.note} + ${refCount} 张参考图输入` : base.note,
  };
}
