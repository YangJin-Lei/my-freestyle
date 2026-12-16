import { z } from "zod";
import {
  CandidateObjectiveScore,
  type RecordPreferenceInput,
  UserPreferenceProfile,
} from "../models/preview";

export interface EvaluatorImage {
  readonly imageBase64: string;
  readonly mime: string;
}

export interface ScoreCandidatesInput {
  readonly batchId: string;
  readonly stage: "apparel" | "outfit" | "pose";
  readonly reference: EvaluatorImage;
  readonly preserveBackground?: boolean;
  readonly candidates: readonly (EvaluatorImage & {
    readonly variantIndex: number;
    readonly assetId: string;
    readonly anchorTopY?: number;
    readonly targetBottomY?: number;
    readonly headTopY?: number;
    readonly footBottomY?: number;
  })[];
}

export const ScoreCandidatesResult = z.object({
  candidates: z.array(
    z.object({
      variantIndex: z.number().int().min(0).max(1),
      objectiveScore: CandidateObjectiveScore,
    }),
  ),
  recommendedVariantIndex: z.number().int().min(0).max(1).optional(),
});
export type ScoreCandidatesResult = z.infer<typeof ScoreCandidatesResult>;

export interface PreferenceFeedback extends RecordPreferenceInput {
  readonly feedbackId: string;
  readonly createdAt: number;
}

export interface SummarizePreferencesInput {
  readonly category?: string;
  readonly feedback: readonly PreferenceFeedback[];
}

export const EvaluatorPreferenceSummary = UserPreferenceProfile.omit({ source: true });
export type EvaluatorPreferenceSummary = z.infer<typeof EvaluatorPreferenceSummary>;

export interface FitEvaluatorPort {
  scoreCandidates(input: ScoreCandidatesInput): Promise<ScoreCandidatesResult | undefined>;
  summarizePreferences(
    input: SummarizePreferencesInput,
  ): Promise<EvaluatorPreferenceSummary | undefined>;
}
