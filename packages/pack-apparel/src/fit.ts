import type { FitRuleSet } from "@freestyle/sdk";

export const fit: FitRuleSet = {
  evaluate: () => ({
    score: 0,
    confidence: 0,
    reasons: [
      {
        code: "apparel.fit_pending",
        message: "服饰适配规则将在 v0.1 实现阶段接入",
      },
    ],
  }),
};
