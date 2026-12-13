import { z } from "@freestyle/sdk";

export const CurrencyCode = z
  .string()
  .trim()
  .length(3)
  .transform((value) => value.toUpperCase());

export const PriceSnapshot = z.object({
  id: z.string().min(1),
  itemKey: z.string().min(1),
  title: z.string().optional(),
  brand: z.string().optional(),
  category: z.string().min(1),
  priceAmount: z.number().nonnegative(),
  currency: z.string().length(3),
  source: z.string().min(1),
  recordedAt: z.string().min(1),
  notes: z.string().optional(),
});
export type PriceSnapshot = z.infer<typeof PriceSnapshot>;

export const RecordPriceSnapshotInput = z.object({
  itemKey: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  brand: z.string().trim().min(1).optional(),
  category: z.string().trim().min(1),
  priceAmount: z.number().nonnegative(),
  currency: CurrencyCode.default("CNY"),
  source: z.string().trim().min(1).default("manual"),
  recordedAt: z.string().min(1).optional(),
  notes: z.string().optional(),
});
export type RecordPriceSnapshotInput = z.infer<typeof RecordPriceSnapshotInput>;

export const ListPriceSnapshotsInput = z
  .object({
    itemKey: z.string().trim().min(1).optional(),
    brand: z.string().trim().min(1).optional(),
    category: z.string().trim().min(1).optional(),
    currency: CurrencyCode.optional(),
    currentPrice: z.number().nonnegative().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .optional();
export type ListPriceSnapshotsInput = z.infer<typeof ListPriceSnapshotsInput>;

export const CurrencyPriceStats = z.object({
  currency: z.string().length(3),
  sampleCount: z.number().int().nonnegative(),
  minPrice: z.number().nonnegative(),
  maxPrice: z.number().nonnegative(),
  avgPrice: z.number().nonnegative(),
  latestPrice: z.number().nonnegative(),
  currentPercentile: z.number().min(0).max(100),
});
export type CurrencyPriceStats = z.infer<typeof CurrencyPriceStats>;

export const ListPriceSnapshotsOutput = z.object({
  snapshots: z.array(PriceSnapshot),
  minPrice: z.number().nonnegative().optional(),
  maxPrice: z.number().nonnegative().optional(),
  avgPrice: z.number().nonnegative().optional(),
  latestPrice: z.number().nonnegative().optional(),
  currency: z.string().length(3).optional(),
  currentPercentile: z.number().min(0).max(100).optional(),
  mixedCurrencies: z.boolean(),
  byCurrency: z.record(z.string(), CurrencyPriceStats),
});
export type ListPriceSnapshotsOutput = z.infer<typeof ListPriceSnapshotsOutput>;

export const BrandFeedbackSample = z.object({
  feedback: z.string().trim().min(1),
  bias: z.number().optional(),
});
export type BrandFeedbackSample = z.infer<typeof BrandFeedbackSample>;

export const ValueScoreInput = z.object({
  itemKey: z.string().trim().min(1).optional(),
  category: z.string().trim().min(1),
  priceAmount: z.number().nonnegative(),
  currency: CurrencyCode.default("CNY"),
  expectedUses: z.number().positive().optional(),
  maintenanceDays: z.number().positive().optional(),
  fitScore: z.number().min(0).max(1).optional(),
  fitConfidence: z.number().min(0).max(1).optional(),
  brandSatisfaction: z.number().min(0).max(1).optional(),
  brandFeedback: z.array(BrandFeedbackSample).optional(),
});
export type ValueScoreInput = z.infer<typeof ValueScoreInput>;

export const ValueReason = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  detail: z.unknown().optional(),
});
export type ValueReason = z.infer<typeof ValueReason>;

export const ValueVerdict = z.enum(["great_value", "good_value", "fair", "poor"]);
export type ValueVerdict = z.infer<typeof ValueVerdict>;

export const ValueScoreBreakdown = z.object({
  cpwScore: z.number().min(0).max(100),
  cpwWeight: z.number(),
  pricePositionScore: z.number().min(0).max(100),
  pricePositionWeight: z.number(),
  fitAlignmentScore: z.number().min(0).max(100),
  fitAlignmentWeight: z.number(),
  nominalCpw: z.number().nonnegative(),
  effectiveCpw: z.number().nonnegative(),
  expectedUses: z.number().positive(),
  effectiveUses: z.number().positive(),
  unitLabel: z.string().min(1),
  fitRiskHigh: z.boolean(),
  history: z.object({
    sampleCount: z.number().int().nonnegative(),
    currency: z.string().length(3),
    minPrice: z.number().nonnegative().optional(),
    maxPrice: z.number().nonnegative().optional(),
    avgPrice: z.number().nonnegative().optional(),
    latestPrice: z.number().nonnegative().optional(),
    currentPercentile: z.number().min(0).max(100).optional(),
  }),
});
export type ValueScoreBreakdown = z.infer<typeof ValueScoreBreakdown>;

export const ValueScoreOutput = z.object({
  score: z.number().min(0).max(100),
  verdict: ValueVerdict,
  currency: z.string().length(3),
  priceAmount: z.number().nonnegative(),
  breakdown: ValueScoreBreakdown,
  reasons: z.array(ValueReason),
});
export type ValueScoreOutput = z.infer<typeof ValueScoreOutput>;
