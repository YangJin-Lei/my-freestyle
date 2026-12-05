import type { UsageModel } from "@freestyle/sdk";

export const usage: UsageModel = {
  estimateUses: () => ({
    uses: 0,
    confidence: 0,
    basis: "骨架阶段尚未接入使用模型",
  }),
};
