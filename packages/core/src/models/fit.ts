import { z } from "zod";
import { Offer } from "./offer";

export const Reason = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  detail: z.unknown().optional(),
});
export type Reason = z.infer<typeof Reason>;

export const FitReason = Reason;
export type FitReason = Reason;

export const FitPick = z.object({
  kind: z.string().min(1),
  label: z.string().min(1),
  value: z.string().min(1),
});
export type FitPick = z.infer<typeof FitPick>;

export const FitResult = z.object({
  score: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  pick: FitPick.optional(),
  reasons: z.array(Reason).default([]),
  sampleSize: z.number().int().nonnegative().optional(),
});
export type FitResult = z.infer<typeof FitResult>;

export const FitQuery = z.object({
  category: z.string().min(1),
  offer: Offer,
});
export type FitQuery = z.infer<typeof FitQuery>;

export const FitAdvice = z.object({
  category: z.string().min(1),
  offerId: z.string().min(1),
  result: FitResult,
  generatedAt: z.string().min(1),
});
export type FitAdvice = z.infer<typeof FitAdvice>;
