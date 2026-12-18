import { z } from "zod";
import {
  CandidateObjectiveScore,
  CompareFacesResult,
  HemDeltaComparison,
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
  readonly garment?: EvaluatorImage;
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
  hemDeltaComparison: HemDeltaComparison.optional(),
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

export interface FaceCompareRequest {
  readonly subject: EvaluatorImage;
  readonly candidates: readonly (EvaluatorImage & { readonly assetId: string })[];
  readonly subjectHeadTopY?: number;
  readonly returnCrops?: boolean;
}
export const FaceCompareResponse = CompareFacesResult;
export type FaceCompareResponse = z.infer<typeof FaceCompareResponse>;

export interface ContactSheetRequest {
  readonly stage: ScoreCandidatesInput["stage"];
  readonly subject: EvaluatorImage;
  readonly garment?: EvaluatorImage;
  readonly headTopY?: number;
  readonly anchorTopY?: number;
  readonly candidates: readonly (EvaluatorImage & {
    readonly variantIndex: number;
    readonly targetBottomY?: number;
    readonly footBottomY?: number;
    readonly anchorTopY?: number;
    readonly headTopY?: number;
  })[];
}

export const ContactSheetResponse = z.object({
  pngBase64: z.string().min(1),
});
export type ContactSheetResponse = z.infer<typeof ContactSheetResponse>;

export interface VisualGuideRequest {
  readonly subjectBase64: string;
  readonly garmentBase64: string;
  readonly anchor: Readonly<{ topY: number; bottomY: number; leftX: number; rightX: number }>;
  readonly opacity?: number;
}

export const VisualGuideResponse = z.object({
  mime: z.literal("image/png"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  imageBase64: z.base64().min(1),
});
export type VisualGuideResponse = z.infer<typeof VisualGuideResponse>;

export interface FitEvaluatorPort {
  composeVisualGuide?(input: VisualGuideRequest): Promise<VisualGuideResponse | undefined>;
  scoreCandidates(input: ScoreCandidatesInput): Promise<ScoreCandidatesResult | undefined>;
  summarizePreferences(
    input: SummarizePreferencesInput,
  ): Promise<EvaluatorPreferenceSummary | undefined>;
  compareFaces?(input: FaceCompareRequest): Promise<FaceCompareResponse | undefined>;
  renderContactSheet?(input: ContactSheetRequest): Promise<ContactSheetResponse | undefined>;
}
