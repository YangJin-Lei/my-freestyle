import type { FeedbackVocabulary } from "@freestyle/sdk";

export const feedback: FeedbackVocabulary = {
  id: "footwear_fit",
  options: ["挤脚", "刚好", "偏松"],
  bias: (option) => {
    if (option === "挤脚") {
      return -1;
    }
    if (option === "偏松") {
      return 1;
    }
    return 0;
  },
};
