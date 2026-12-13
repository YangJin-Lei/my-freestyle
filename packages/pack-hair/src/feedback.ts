import type { FeedbackVocabulary } from "@freestyle/sdk";

export const HAIR_FEEDBACK_OPTIONS = ["显脸大", "合适", "难打理", "显发量少", "贴头皮"] as const;

export type HairFeedbackOption = (typeof HAIR_FEEDBACK_OPTIONS)[number];

const FEEDBACK_BIAS: Record<string, number> = {
  合适: 0,
  显脸大: -1,
  显发量少: -0.9,
  贴头皮: -0.85,
  难打理: -0.7,
};

export const feedback: FeedbackVocabulary = {
  id: "hair_fit",
  options: HAIR_FEEDBACK_OPTIONS,
  bias: (option) => FEEDBACK_BIAS[option] ?? 0,
};

export function isNegativeHairFeedback(option: string): boolean {
  return (FEEDBACK_BIAS[option] ?? 0) < 0;
}
