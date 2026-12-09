import {
  type Ctx,
  defineCapability,
  defineModule,
  FitAdvice,
  type FitAdvice as FitAdviceModel,
  HistoryView,
  ModuleManifest,
  Product,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import {
  CATALOG_ITEMS,
  type CatalogItem,
  type Occasion,
  type Season,
  type Slot,
  type Style,
} from "./catalog";

const manifest = ModuleManifest.parse(rawManifest);

const SeasonSchema = z.enum(["spring", "summer", "autumn", "winter"]);
const OccasionSchema = z.enum(["daily", "work", "date", "sport", "party"]);
const StyleSchema = z.enum(["casual", "minimal", "formal", "street", "sport"]);
const SlotSchema = z.enum(["top", "bottom", "outerwear", "shoes", "accessory"]);

const RecommendOffersInput = z.object({
  scene: z.enum(["apparel", "footwear", "outfit"]).default("outfit"),
  slot: SlotSchema.optional(),
  occasion: OccasionSchema.optional(),
  season: SeasonSchema.optional(),
  style: StyleSchema.optional(),
  budget: z.number().positive().optional(),
  count: z.number().int().min(1).max(10).default(3),
});

const RecommendOutfitsInput = z.object({
  occasion: OccasionSchema.optional(),
  season: SeasonSchema.optional(),
  style: StyleSchema.optional(),
  budget: z.number().positive().optional(),
  count: z.number().int().min(1).max(5).default(3),
});

const RecommendedItem = z.object({
  offer: Product,
  score: z.number().min(0).max(1),
  reasons: z.array(z.string()),
  fitAdvice: FitAdvice.optional(),
});

const OffersResult = z.object({
  scene: z.enum(["apparel", "footwear", "outfit"]),
  generatedAt: z.string().min(1),
  candidates: z.array(RecommendedItem),
});

const OutfitItem = z.object({
  slot: SlotSchema,
  offer: Product,
  score: z.number().min(0).max(1),
  reasons: z.array(z.string()),
  fitAdvice: FitAdvice.optional(),
});

const OutfitCandidate = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  score: z.number().min(0).max(1),
  items: z.array(OutfitItem).min(1),
  reasons: z.array(z.string()),
});

const OutfitsResult = z.object({
  generatedAt: z.string().min(1),
  outfits: z.array(OutfitCandidate),
});

const SEASON_LABEL: Record<Season, string> = {
  spring: "春季",
  summer: "夏季",
  autumn: "秋季",
  winter: "冬季",
};

const OCCASION_LABEL: Record<Occasion, string> = {
  daily: "日常",
  work: "通勤",
  date: "约会",
  sport: "运动",
  party: "聚会",
};

const STYLE_LABEL: Record<Style, string> = {
  casual: "休闲",
  minimal: "简约",
  formal: "正式",
  street: "街头",
  sport: "运动",
};

interface Preferences {
  readonly season?: Season;
  readonly occasion?: Occasion;
  readonly style?: Style;
  readonly budget?: number;
}

interface HistorySignals {
  readonly brandCounts: ReadonlyMap<string, number>;
  readonly recentTitles: ReadonlySet<string>;
}

interface RankedItem {
  readonly item: CatalogItem;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly fitAdvice?: FitAdviceModel;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function buildSignals(history: z.infer<typeof HistoryView>, now: Date): HistorySignals {
  const brandCounts = new Map<string, number>();
  const recentTitles = new Set<string>();
  const cutoff = now.getTime() - 180 * 24 * 60 * 60 * 1000;

  for (const purchase of history.purchases) {
    if (purchase.brand) {
      brandCounts.set(purchase.brand, (brandCounts.get(purchase.brand) ?? 0) + 1);
    }
    if (purchase.title) {
      const purchasedAt = Date.parse(purchase.purchasedAt);
      if (Number.isFinite(purchasedAt) && purchasedAt >= cutoff) {
        recentTitles.add(purchase.title);
      }
    }
  }

  return { brandCounts, recentTitles };
}

async function fitFor(ctx: Ctx, item: CatalogItem): Promise<FitAdviceModel | undefined> {
  if (item.offer.category !== "apparel" && item.offer.category !== "footwear") {
    return undefined;
  }
  try {
    return FitAdvice.parse(
      await ctx.call("fit.recommend", { category: item.offer.category, offer: item.offer }),
    );
  } catch {
    return undefined;
  }
}

function matchesPreference(preferences: readonly (boolean | undefined)[]): {
  ratio: number;
  matched: number;
} {
  const active = preferences.filter((value): value is boolean => value !== undefined);
  const matched = active.filter(Boolean).length;
  return { ratio: active.length > 0 ? matched / active.length : 0.5, matched };
}

async function rankItems(
  ctx: Ctx,
  pool: readonly CatalogItem[],
  preferences: Preferences,
  signals: HistorySignals,
): Promise<RankedItem[]> {
  const ranked = await Promise.all(
    pool.map(async (item): Promise<RankedItem> => {
      const price = item.offer.price?.amount;
      if (preferences.budget !== undefined && price !== undefined && price > preferences.budget) {
        return { item, score: -1, reasons: [], fitAdvice: undefined };
      }

      const fitAdvice = await fitFor(ctx, item);
      const { ratio, matched } = matchesPreference([
        preferences.season ? item.seasons.includes(preferences.season) : undefined,
        preferences.occasion ? item.occasions.includes(preferences.occasion) : undefined,
        preferences.style ? item.styles.includes(preferences.style) : undefined,
      ]);

      const brand = item.offer.brand;
      const brandCount = brand ? (signals.brandCounts.get(brand) ?? 0) : 0;
      const affinity = Math.min(1, brandCount / 2);
      const isRecent = signals.recentTitles.has(item.offer.title);
      const fitScore = fitAdvice?.result.score ?? 0;
      const hasFit = fitAdvice !== undefined;

      const base = hasFit
        ? 0.2 + 0.3 * ratio + 0.35 * fitScore + 0.15 * affinity
        : 0.5 + 0.35 * ratio + 0.15 * affinity;
      const score = clamp(base - (isRecent ? 0.2 : 0), 0, 1);

      const reasons: string[] = [];
      if (preferences.season && item.seasons.includes(preferences.season)) {
        reasons.push(`适合${SEASON_LABEL[preferences.season]}`);
      }
      if (preferences.occasion && item.occasions.includes(preferences.occasion)) {
        reasons.push(`适合${OCCASION_LABEL[preferences.occasion]}`);
      }
      if (preferences.style && item.styles.includes(preferences.style)) {
        reasons.push(`${STYLE_LABEL[preferences.style]}风格`);
      }
      if (brandCount > 0 && brand) {
        reasons.push(`你购买过 ${brand}`);
      }
      if (fitAdvice?.result.pick) {
        reasons.push(`尺码建议 ${fitAdvice.result.pick.label}`);
      } else if (fitAdvice?.result.reasons[0]) {
        reasons.push(fitAdvice.result.reasons[0].message);
      }
      if (isRecent) {
        reasons.push("近期已购买近似同款");
      }
      if (reasons.length === 0 && matched === 0) {
        reasons.push("基础款候选");
      }

      return {
        item,
        score: Number(score.toFixed(3)),
        reasons: reasons.slice(0, 4),
        fitAdvice,
      };
    }),
  );

  const filtered = ranked.filter((entry) => entry.score >= 0);
  filtered.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    const leftPrice = left.item.offer.price?.amount ?? Number.POSITIVE_INFINITY;
    const rightPrice = right.item.offer.price?.amount ?? Number.POSITIVE_INFINITY;
    return leftPrice - rightPrice;
  });

  return filtered;
}

function poolForScene(scene: "apparel" | "footwear" | "outfit", slot?: Slot): CatalogItem[] {
  return CATALOG_ITEMS.filter((item) => {
    if (slot && item.slot !== slot) {
      return false;
    }
    if (scene === "apparel") {
      return item.offer.category === "apparel";
    }
    if (scene === "footwear") {
      return item.offer.category === "footwear";
    }
    return true;
  });
}

function toRecommended(ranked: RankedItem) {
  return {
    offer: ranked.item.offer,
    score: ranked.score,
    reasons: [...ranked.reasons],
    fitAdvice: ranked.fitAdvice,
  };
}

export default defineModule({
  manifest,
  register(registrar) {
    registrar.capability(
      defineCapability({
        id: "recommend.offers",
        risk: "read",
        input: RecommendOffersInput,
        output: OffersResult,
        handler: async (input, ctx) => {
          const history = HistoryView.parse(await ctx.call("history.list", {}));
          const signals = buildSignals(history, ctx.now());
          const ranked = await rankItems(
            ctx,
            poolForScene(input.scene, input.slot),
            input,
            signals,
          );
          const candidates = ranked.slice(0, input.count).map(toRecommended);
          ctx.emit("RecommendationGenerated", {
            kind: "offers",
            scene: input.scene,
            count: candidates.length,
          });
          return {
            scene: input.scene,
            generatedAt: ctx.now().toISOString(),
            candidates,
          };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "recommend.outfits",
        risk: "read",
        input: RecommendOutfitsInput,
        output: OutfitsResult,
        handler: async (input, ctx) => {
          const history = HistoryView.parse(await ctx.call("history.list", {}));
          const signals = buildSignals(history, ctx.now());
          const preferences: Preferences = input;

          const bySlot = new Map<Slot, RankedItem[]>();
          for (const slot of ["top", "bottom", "shoes", "accessory"] as const) {
            bySlot.set(
              slot,
              await rankItems(
                ctx,
                CATALOG_ITEMS.filter((item) => item.slot === slot),
                preferences,
                signals,
              ),
            );
          }
          const outerwear =
            input.season === "summer"
              ? []
              : await rankItems(
                  ctx,
                  CATALOG_ITEMS.filter((item) => item.slot === "outerwear"),
                  preferences,
                  signals,
                );

          const tops = bySlot.get("top")?.slice(0, 2) ?? [];
          const bottoms = bySlot.get("bottom")?.slice(0, 2) ?? [];
          const shoes = bySlot.get("shoes")?.slice(0, 2) ?? [];
          const accessories = bySlot.get("accessory")?.slice(0, 1) ?? [];
          const outerwears = outerwear.slice(0, 1);

          const combinations: RankedItem[][] = [];
          for (const top of tops) {
            for (const bottom of bottoms) {
              for (const shoe of shoes) {
                const combination = [top, bottom, shoe];
                if (outerwears[0]) {
                  combination.push(outerwears[0]);
                }
                if (accessories[0]) {
                  combination.push(accessories[0]);
                }
                combinations.push(combination);
              }
            }
          }

          const outfits: Array<Omit<z.infer<typeof OutfitCandidate>, "id" | "title">> = [];
          for (const combination of combinations) {
            const total = combination.reduce(
              (sum, ranked) => sum + (ranked.item.offer.price?.amount ?? 0),
              0,
            );
            if (input.budget !== undefined && total > input.budget) {
              continue;
            }
            const score =
              combination.reduce((sum, ranked) => sum + ranked.score, 0) / combination.length;
            const reasons = [`共 ${combination.length} 件单品`];
            if (total > 0) {
              reasons.push(`总价 ${total} CNY`);
            }
            if (input.occasion) {
              reasons.push(`适合${OCCASION_LABEL[input.occasion]}`);
            }
            outfits.push({
              score: Number(score.toFixed(3)),
              items: combination.map((ranked) => ({
                slot: ranked.item.slot,
                offer: ranked.item.offer,
                score: ranked.score,
                reasons: [...ranked.reasons],
                fitAdvice: ranked.fitAdvice,
              })),
              reasons,
            });
          }

          outfits.sort((left, right) => right.score - left.score);
          const selected = outfits.slice(0, input.count).map((outfit, index) => ({
            ...outfit,
            id: `outfit-${index + 1}`,
            title: `${STYLE_LABEL[input.style ?? "minimal"]}搭配 ${index + 1}`,
          }));

          ctx.emit("RecommendationGenerated", {
            kind: "outfits",
            count: selected.length,
          });
          return { generatedAt: ctx.now().toISOString(), outfits: selected };
        },
      }),
    );
  },
});
