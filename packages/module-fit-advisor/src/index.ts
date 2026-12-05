import {
  defineCapability,
  defineModule,
  FitAdvice,
  FitQuery,
  type FitResult,
  type HistoryView,
  ModuleManifest,
  type Offer,
  type ProfileView,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";

const manifest = ModuleManifest.parse(rawManifest);

function offerBrand(offer: Offer): string | undefined {
  return offer.kind === "product" ? offer.brand : offer.provider;
}

function relevantFeedback(records: HistoryView["feedback"], offer: Offer): HistoryView["feedback"] {
  const brand = offerBrand(offer);
  if (brand) {
    return records.filter((record) => record.brand === brand);
  }
  if (offer.kind === "product" && offer.shop) {
    return records.filter((record) => record.shop === offer.shop);
  }
  return [];
}

function withFeedback(
  base: FitResult,
  records: HistoryView["feedback"],
  biasOf: (option: string) => number,
): FitResult {
  if (records.length === 0) {
    return base;
  }
  const mean = records.reduce((sum, record) => sum + biasOf(record.feedback), 0) / records.length;
  const effectiveWeight = records.length / (records.length + 4);
  return {
    ...base,
    confidence: Math.min(1, base.confidence + 0.15 * effectiveWeight),
    reasons: [
      ...base.reasons,
      {
        code: "fit.feedback_used",
        message: `参考 ${records.length} 条同品牌反馈，平均偏差 ${mean.toFixed(2)}（负值偏小/紧，正值偏大/松）`,
        detail: { sampleSize: records.length, mean, effectiveWeight },
      },
    ],
  };
}

export default defineModule({
  manifest,
  register(registrar) {
    const packs = registrar.packs;

    registrar.capability(
      defineCapability({
        id: "fit.recommend",
        risk: "read",
        input: FitQuery,
        output: FitAdvice,
        handler: async (query, ctx) => {
          const generatedAt = ctx.now().toISOString();
          const pack = packs.get(query.category);
          if (!pack) {
            return {
              category: query.category,
              offerId: query.offer.id,
              generatedAt,
              result: {
                score: 0,
                confidence: 0,
                reasons: [
                  { code: "fit.pack_missing", message: `尚未加载品类包 ${query.category}` },
                ],
              },
            };
          }

          const [profile, history] = await Promise.all([
            ctx.call("profile.get", { domains: pack.requiredDomains }) as Promise<ProfileView>,
            ctx.call("history.list", { category: query.category }) as Promise<HistoryView>,
          ]);

          const base = await pack.fit.evaluate(ctx, profile, query.offer);
          const result = withFeedback(
            base,
            relevantFeedback(history.feedback, query.offer),
            pack.feedback.bias,
          );

          return { category: query.category, offerId: query.offer.id, generatedAt, result };
        },
      }),
    );
  },
});
