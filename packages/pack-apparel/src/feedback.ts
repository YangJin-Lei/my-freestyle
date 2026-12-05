import type { FeedbackVocabulary } from "@freestyle/sdk";

export const feedback: FeedbackVocabulary = {
  id: "apparel_fit",
  options: ["偏小", "合适", "偏大"],
  bias: (option) => {
    if (option === "偏小") {
      return -1;
    }
    if (option === "偏大") {
      return 1;
    }
    return 0;
  },
};
