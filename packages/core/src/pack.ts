import { z } from "zod";
import type { Ctx } from "./capability";
import type { FitResult } from "./models/fit";
import type { HistoryView } from "./models/history";
import type { Offer } from "./models/offer";
import type { ImageRequest, PreviewSpec, PreviewTier, SelectionRef } from "./models/preview";
import type { ProfileView } from "./models/profile";
import { ProfileDomainId } from "./models/profile";

export interface FeedbackVocabulary {
  readonly id: string;
  readonly options: readonly string[];
  bias(option: string): number;
}

export interface FitRuleSet {
  evaluate(ctx: Ctx, subject: ProfileView, offer: Offer): FitResult | Promise<FitResult>;
}

export interface UsageEstimate {
  readonly uses: number;
  readonly confidence: number;
  readonly basis: string;
}

export interface UsageModel {
  estimateUses(
    ctx: Ctx,
    offer: Offer,
    history: HistoryView,
  ): UsageEstimate | Promise<UsageEstimate>;
}

export interface PreviewRecipe {
  readonly tiers: ReadonlySet<PreviewTier>;
  buildSpec(ctx: Ctx, selection: SelectionRef): PreviewSpec;
  renderLocal?(spec: PreviewSpec): string;
  buildGenerationRequest?(spec: PreviewSpec, tier: 1 | 2): ImageRequest;
}

export interface CategoryPack {
  readonly id: string;
  readonly parent?: string;
  readonly requiredDomains: readonly ProfileDomainId[];
  readonly attributeSchema: z.ZodTypeAny;
  readonly fit: FitRuleSet;
  readonly feedback: FeedbackVocabulary;
  readonly usage: UsageModel;
  readonly preview?: PreviewRecipe;
}

export const PackManifest = z.object({
  kind: z.literal("pack"),
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  parent: z.string().min(1).optional(),
  version: z.string().min(1),
  apiVersion: z.string().min(1),
  description: z.string().optional(),
  requires: z
    .object({
      domains: z.array(ProfileDomainId).default([]),
    })
    .default({ domains: [] }),
});
export type PackManifest = z.infer<typeof PackManifest>;

export interface PackDefinition {
  readonly manifest: PackManifest;
  readonly pack: CategoryPack;
}

export function definePack<P extends PackDefinition>(definition: P): P {
  return definition;
}
