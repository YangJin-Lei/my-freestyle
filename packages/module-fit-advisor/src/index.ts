import {
  type Ctx,
  defineCapability,
  defineModule,
  FitAdvice,
  FitQuery,
  ModuleManifest,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";

const manifest = ModuleManifest.parse(rawManifest);

const recommendFit = defineCapability({
  id: "fit.recommend",
  risk: "read",
  input: FitQuery,
  output: FitAdvice,
  handler: async (query: FitQuery, ctx: Ctx) => {
    await Promise.all([ctx.call("profile.get", {}), ctx.call("history.list", {})]);
    return {
      category: query.category,
      offerId: query.offer.id,
      generatedAt: ctx.now().toISOString(),
      result: {
        score: 0,
        confidence: 0,
        reasons: [
          {
            code: "fit.data_missing",
            message: "骨架阶段尚未接入个人数据、尺码表与反馈",
          },
        ],
      },
    };
  },
});

export default defineModule({
  manifest,
  register(registrar) {
    registrar.capability(recommendFit);
  },
});
