import { z } from "zod";
import { Money } from "./offer";

export const PurchaseSource = z.enum(["manual", "csv", "commerce"]);
export type PurchaseSource = z.infer<typeof PurchaseSource>;

export const PurchaseRecord = z.object({
  id: z.string().min(1),
  offerId: z.string().min(1),
  category: z.string().min(1),
  title: z.string().optional(),
  brand: z.string().optional(),
  purchasedAt: z.string().min(1),
  price: Money.optional(),
  sizeLabel: z.string().optional(),
  sizeAssetId: z.string().optional(),
  source: PurchaseSource.default("manual"),
});
export type PurchaseRecord = z.infer<typeof PurchaseRecord>;

export const FitFeedbackRecord = z.object({
  id: z.string().min(1),
  purchaseId: z.string().min(1),
  category: z.string().min(1),
  offerId: z.string().min(1),
  brand: z.string().optional(),
  shop: z.string().optional(),
  feedback: z.string().min(1),
  comment: z.string().optional(),
  recordedAt: z.string().min(1),
});
export type FitFeedbackRecord = z.infer<typeof FitFeedbackRecord>;

export const HistoryView = z.object({
  purchases: z.array(PurchaseRecord).default([]),
  feedback: z.array(FitFeedbackRecord).default([]),
});
export type HistoryView = z.infer<typeof HistoryView>;

export const HistoryListInput = z.object({
  category: z.string().min(1).optional(),
});
export type HistoryListInput = z.infer<typeof HistoryListInput>;

export const PurchaseInput = z.object({
  offerId: z.string().min(1).optional(),
  category: z.string().min(1),
  title: z.string().optional(),
  brand: z.string().optional(),
  purchasedAt: z.string().min(1).optional(),
  price: Money.optional(),
  sizeLabel: z.string().optional(),
  sizeAssetId: z.string().optional(),
  source: PurchaseSource.optional(),
});
export type PurchaseInput = z.infer<typeof PurchaseInput>;

export const FeedbackInput = z.object({
  purchaseId: z.string().min(1),
  feedback: z.string().min(1),
  comment: z.string().optional(),
  brand: z.string().optional(),
  shop: z.string().optional(),
  recordedAt: z.string().min(1).optional(),
});
export type FeedbackInput = z.infer<typeof FeedbackInput>;
