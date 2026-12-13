import type { ImageGenerator, ImageRequest } from "@freestyle/sdk";

export interface CostRangeUsd {
  readonly min: number;
  readonly max: number;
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
  /** 可选最大长边像素上限（含），用于区分 0.5K/1K/2K/4K 或方图/竖图档位 */
  readonly maxLongEdge?: number;
  /** 是否要求非方图（例如 1024x1536 / 9:16） */
  readonly nonSquareOnly?: boolean;
  readonly costUsd: CostRangeUsd;
  readonly note: string;
}

export interface CostEstimationInput {
  readonly provider?: string;
  readonly model?: string;
  readonly width?: number;
  readonly height?: number;
  readonly cacheHit?: boolean;
  readonly generator?: Pick<ImageGenerator, "id" | "model" | "estimateCost">;
  readonly overrides?: readonly PricingTierRule[];
}

export interface CostEstimationResult {
  readonly resolution: Resolution;
  readonly estimatedCostUsd: CostRangeUsd;
  readonly matchedRuleId: string;
  readonly note: string;
}

export const DEFAULT_IMAGE_RESOLUTION: Resolution = {
  width: 1024,
  height: 1536,
};

/**
 * 内置静态单次生图参考价表（USD / image），覆盖 OpenAI gpt-image、Gemini Nano Banana、Cloudflare Workers AI。
 * 可通过传入 overrides 进行静态或配置级覆盖。
 */
export const DEFAULT_IMAGE_PRICING_TABLE: readonly PricingTierRule[] = [
  // OpenAI GPT Image 系列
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
    costUsd: { min: 0, max: 0.004 },
    note: "Cloudflare Workers AI（免费额度 $0，超额约 $0.001~$0.004/张）",
  },
  {
    id: "cloudflare:flux-schnell:high",
    modelPattern: /(?:flux-1-schnell|sdxl-lightning)/i,
    costUsd: { min: 0, max: 0.008 },
    note: "Cloudflare Workers AI 高分辨率（免费额度 $0，超额约 $0.008/张）",
  },
  {
    id: "cloudflare:workers-ai:1k",
    providerPattern: "cloudflare",
    modelPattern: /^@cf\//i,
    maxLongEdge: 1024,
    costUsd: { min: 0, max: 0.015 },
    note: "Cloudflare Workers AI（免费额度 $0，超额按 Neurons 计费）",
  },
  {
    id: "cloudflare:workers-ai:high",
    modelPattern: /^@cf\//i,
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

export function resolveResolution(width?: number, height?: number): Resolution {
  return {
    width: width && width > 0 ? Math.round(width) : DEFAULT_IMAGE_RESOLUTION.width,
    height: height && height > 0 ? Math.round(height) : DEFAULT_IMAGE_RESOLUTION.height,
  };
}

function matchesRule(
  rule: PricingTierRule,
  provider: string,
  model: string,
  resolution: Resolution,
): boolean {
  if (
    rule.providerPattern &&
    !provider.toLowerCase().includes(rule.providerPattern.toLowerCase())
  ) {
    return false;
  }
  if (!rule.modelPattern.test(model)) {
    return false;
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

export function estimateGenerationCost(input: CostEstimationInput): CostEstimationResult {
  const resolution = resolveResolution(input.width, input.height);
  if (input.cacheHit) {
    return {
      resolution,
      estimatedCostUsd: { min: 0, max: 0 },
      matchedRuleId: "cache_hit",
      note: "命中本地 Spec 缓存，本次不会调用外部生图服务（$0）",
    };
  }

  const provider = input.provider ?? input.generator?.id ?? "";
  const model = input.model ?? input.generator?.model ?? "";

  const rules = [...(input.overrides ?? []), ...DEFAULT_IMAGE_PRICING_TABLE];
  for (const rule of rules) {
    if (matchesRule(rule, provider, model, resolution)) {
      return {
        resolution,
        estimatedCostUsd: rule.costUsd,
        matchedRuleId: rule.id,
        note: rule.note,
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
      const amount = Math.max(0, Math.round(est.amount * 10000) / 10000);
      return {
        resolution,
        estimatedCostUsd: { min: amount, max: amount },
        matchedRuleId: "adapter_estimate",
        note: est.note ?? "由生图适配器返回预估单价",
      };
    }
  }

  if (provider.toLowerCase().includes("cloudflare")) {
    return {
      resolution,
      estimatedCostUsd: { min: 0, max: 0.015 },
      matchedRuleId: "cloudflare:fallback",
      note: "Cloudflare Workers AI（免费额度 $0，超额按 Neurons 计费）",
    };
  }

  return {
    resolution,
    estimatedCostUsd: { min: 0.02, max: 0.15 },
    matchedRuleId: "default:fallback",
    note: "未知模型默认估算区间（以实际服务商账单为准）",
  };
}
