import {
  type CategoryPack,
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

function relevantFeedback(
  records: HistoryView["feedback"],
  offer: Offer,
  includeOfferId: boolean,
): HistoryView["feedback"] {
  const brand = offerBrand(offer);
  const shop = offer.kind === "product" ? offer.shop : undefined;
  return records.filter((record) => {
    if (includeOfferId && record.offerId === offer.id) {
      return true;
    }
    if (brand && record.brand === brand) {
      return true;
    }
    if (shop && record.shop === shop) {
      return true;
    }
    return false;
  });
}

function isSizeOrientedPack(pack: CategoryPack, base: FitResult, offer: Offer): boolean {
  if (base.pick?.kind === "size") {
    return true;
  }
  if (pack.feedback.options.includes("偏小") || pack.feedback.options.includes("偏大")) {
    return true;
  }
  return offer.kind === "product" && offer.sizeChart !== undefined;
}

function hasPackHandledHistory(base: FitResult): boolean {
  if (base.sampleSize !== undefined) {
    return true;
  }
  return base.reasons.some(
    (reason) => reason.code.startsWith("fit.feedback") || reason.code.includes("history_"),
  );
}

function withFeedback(
  pack: CategoryPack,
  base: FitResult,
  offer: Offer,
  allFeedback: HistoryView["feedback"],
): FitResult {
  // 若品类包已在自身评估内处理历史反馈（例如非尺寸品类自行按款式/关键词降权），不覆盖其结论或重复加权。
  if (hasPackHandledHistory(base)) {
    return base;
  }

  const sizeOriented = isSizeOrientedPack(pack, base, offer);
  const records = relevantFeedback(allFeedback, offer, !sizeOriented);
  if (records.length === 0) {
    return base;
  }

  const mean =
    records.reduce((sum, record) => sum + pack.feedback.bias(record.feedback), 0) / records.length;
  const effectiveWeight = records.length / (records.length + 4);
  const message = sizeOriented
    ? `参考 ${records.length} 条同品牌反馈，平均偏差 ${mean.toFixed(2)}（负值偏小/紧，正值偏大/松）`
    : `参考 ${records.length} 条历史反馈，平均倾向 ${mean.toFixed(2)}（负值代表体验欠佳，0 为合适）`;

  return {
    ...base,
    confidence: Math.min(1, base.confidence + 0.15 * effectiveWeight),
    reasons: [
      ...base.reasons,
      {
        code: "fit.feedback_used",
        message,
        detail: { sampleSize: records.length, mean, effectiveWeight, sizeOriented },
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
          const result = withFeedback(pack, base, query.offer, history.feedback);

          return { category: query.category, offerId: query.offer.id, generatedAt, result };
        },
      }),
    );
  },
});
