import { Offer, SizeChartRow, z } from "@freestyle/sdk";

export const FitStyle = z.enum(["slim", "regular", "oversized"]);
export type FitStyle = z.infer<typeof FitStyle>;

function optString() {
  return z.preprocess(
    (value) => (value === null || (typeof value === "string" && !value.trim()) ? undefined : value),
    z.string().trim().min(1).optional(),
  );
}

function optPositiveNumber() {
  return z.preprocess(
    (value) => (value === null ? undefined : value),
    z.number().positive().optional(),
  );
}

export const ParsedUpperItem = z.object({
  title: optString(),
  brand: optString(),
  category: z.preprocess(
    (value) => (value === null || (typeof value === "string" && !value.trim()) ? undefined : value),
    z.string().trim().min(1).default("apparel"),
  ),
  imageUrl: optString(),
  price: z.number().nonnegative().optional(),
  garmentLengthCm: optPositiveNumber(),
  garmentChestCm: optPositiveNumber(),
  garmentShoulderCm: optPositiveNumber(),
  sleeveLengthCm: optPositiveNumber(),
  fitStyle: z.preprocess((value) => (value === null ? undefined : value), FitStyle.optional()),
  fabric: optString(),
  sizeChart: z.array(SizeChartRow).default([]),
});
export type ParsedUpperItem = z.infer<typeof ParsedUpperItem>;

export const ParseUrlInput = z.object({
  url: z.string().min(1),
  timeoutMs: z.number().int().min(500).max(30_000).optional(),
  maxBytes: z.number().int().min(1024).max(2_000_000).optional(),
});
export type ParseUrlInput = z.infer<typeof ParseUrlInput>;

export const ParseUrlOutput = z.object({
  parseStatus: z.enum(["parsed", "partial", "blocked_needs_fallback"]),
  blockReason: z
    .enum([
      "login_wall",
      "captcha",
      "js_rendered",
      "no_size_chart",
      "network_error",
      "unsupported_url",
    ])
    .optional(),
  platformHint: z.string().optional(),
  recommendedFallback: z.literal("paste_images").optional(),
  status: z.enum(["succeeded", "partial", "fallback_required"]),
  url: z.string().min(1),
  sourceMode: z.enum(["llm_enhanced", "html_rules", "fallback"]),
  item: ParsedUpperItem.optional(),
  sizeTableSnippet: z.string().optional(),
  missingFields: z.array(z.string()).default([]),
  reason: z.string().optional(),
  message: z.string().optional(),
  fallbackHint: z.string().optional(),
});
export type ParseUrlOutput = z.infer<typeof ParseUrlOutput>;

export const ParseImageInput = z.object({
  assetId: z.string().min(1),
  hints: z.string().optional(),
});
export type ParseImageInput = z.infer<typeof ParseImageInput>;

export const ParseImageOutput = z.object({
  status: z.enum(["succeeded", "partial", "fallback_required", "failed"]),
  assetId: z.string().min(1),
  item: ParsedUpperItem.optional(),
  confidence: z.number().min(0).max(1).default(0),
  missingFields: z.array(z.string()).default([]),
  notes: z.string().optional(),
  reason: z.string().optional(),
  message: z.string().optional(),
  fallbackHint: z.string().optional(),
});
export type ParseImageOutput = z.infer<typeof ParseImageOutput>;

export const AdviseFitInput = z.object({
  offer: Offer.optional(),
  item: ParsedUpperItem.optional(),
  selectedSize: z.string().min(1).optional(),
  notes: z.string().optional(),
  enablePromptCacheKey: z.boolean().optional(),
  promptCacheKey: z.string().min(1).optional(),
});
export type AdviseFitInput = z.infer<typeof AdviseFitInput>;

export const FitRiskPoints = z.object({
  chest: z.string().optional(),
  shoulder: z.string().optional(),
  length: z.string().optional(),
  general: z.array(z.string()).default([]),
});
export type FitRiskPoints = z.infer<typeof FitRiskPoints>;

export const CacheTelemetry = z.object({
  prefixHash: z.string().min(1),
  promptCacheKey: z.string().min(1).optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  cachedPromptTokens: z.number().int().nonnegative().optional(),
  uncachedPromptTokens: z.number().int().nonnegative().optional(),
  cacheHitRate: z.number().min(0).max(1).optional(),
});
export type CacheTelemetry = z.infer<typeof CacheTelemetry>;

export const AdviseFitOutput = z.object({
  mode: z.enum(["llm", "rule_fallback"]),
  verdict: z.enum(["recommended", "caution", "not_recommended"]),
  recommendedSize: z.string().optional(),
  summary: z.string().min(1),
  riskPoints: FitRiskPoints,
  pitfallTips: z.array(z.string()).default([]),
  deterministic: z.object({
    score: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
    pick: z.string().optional(),
    reasons: z.array(z.string()).default([]),
  }),
  cacheTelemetry: CacheTelemetry.optional(),
});
export type AdviseFitOutput = z.infer<typeof AdviseFitOutput>;

export const UPPER_ITEM_TRACKED_FIELDS = [
  "title",
  "brand",
  "garmentLengthCm",
  "garmentChestCm",
  "garmentShoulderCm",
  "sleeveLengthCm",
  "fitStyle",
  "fabric",
  "sizeChart",
] as const;

export function computeMissingFields(item: ParsedUpperItem): string[] {
  const missing: string[] = [];
  if (!item.title) {
    missing.push("title");
  }
  if (!item.brand) {
    missing.push("brand");
  }
  if (item.garmentLengthCm === undefined) {
    missing.push("garmentLengthCm");
  }
  if (item.garmentChestCm === undefined) {
    missing.push("garmentChestCm");
  }
  if (item.garmentShoulderCm === undefined) {
    missing.push("garmentShoulderCm");
  }
  if (item.sleeveLengthCm === undefined) {
    missing.push("sleeveLengthCm");
  }
  if (!item.fitStyle) {
    missing.push("fitStyle");
  }
  if (!item.fabric) {
    missing.push("fabric");
  }
  if (item.sizeChart.length === 0) {
    missing.push("sizeChart");
  }
  return missing;
}
