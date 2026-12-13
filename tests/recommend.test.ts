import { describe, expect, it } from "vitest";
import type { Logger } from "../packages/core/src/index";
import fitAdvisor from "../packages/module-fit-advisor/src/index";
import history from "../packages/module-history/src/index";
import profile from "../packages/module-profile/src/index";
import recommend, { formatPickReason } from "../packages/module-recommend/src/index";
import wardrobe from "../packages/module-wardrobe/src/index";
import apparel from "../packages/pack-apparel/src/index";
import footwear from "../packages/pack-footwear/src/index";
import {
  createSqliteRepository,
  loadModules,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "../packages/platform/src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

interface RankedOffer {
  readonly offer: {
    id: string;
    category: string;
    title: string;
    price?: { amount: number };
  };
  readonly score: number;
  readonly reasons: readonly string[];
  readonly fitAdvice?: {
    result: { score: number; pick?: { label: string }; reasons: Array<{ message: string }> };
  };
}

interface OffersResult {
  readonly candidates: RankedOffer[];
}

interface OutfitsResult {
  readonly outfits: Array<{
    id: string;
    score: number;
    items: Array<{ slot: string; offer: { price?: { amount: number } }; fitAdvice?: unknown }>;
  }>;
}

function setup() {
  const db = openDatabase(":memory:");
  const loaded = loadModules({
    modules: [profile, history, fitAdvisor, recommend],
    packs: [apparel, footwear],
    availablePorts: ["Repository"],
    createRepository: (_moduleId, tablePrefix) => createSqliteRepository(db, tablePrefix),
    logger: silentLogger,
  });
  runMigrations(
    db,
    [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
    silentLogger,
  );
  return { db, loaded };
}

async function withProfileAndHistory(loaded: ReturnType<typeof setup>["loaded"]) {
  await loaded.capabilities.call(
    "profile.update",
    {
      domain: "body",
      data: {
        heightCm: 175,
        weightKg: 70,
        chestCm: 98,
        waistCm: 82,
        hipCm: 96,
        shoulderWidthCm: 44,
      },
    },
    loaded.ctx,
  );
  await loaded.capabilities.call(
    "profile.update",
    { domain: "foot", data: { lengthMm: 260, widthMm: 98 } },
    loaded.ctx,
  );
  await loaded.capabilities.call(
    "history.record_purchase",
    {
      category: "apparel",
      title: "宽松 Oxford 衬衫",
      brand: "日常制衣",
      sizeLabel: "M",
    },
    loaded.ctx,
  );
}

describe("recommend 模块", () => {
  it("按场景、季节、场合与预算推荐商品，并给出尺码", async () => {
    const { db, loaded } = setup();
    await withProfileAndHistory(loaded);

    const result = (await loaded.capabilities.call(
      "recommend.offers",
      {
        scene: "apparel",
        occasion: "work",
        season: "autumn",
        style: "minimal",
        budget: 1000,
        count: 3,
      },
      loaded.ctx,
    )) as OffersResult;

    expect(result.candidates).toHaveLength(3);
    expect(result.candidates.every((candidate) => candidate.offer.category === "apparel")).toBe(
      true,
    );
    expect(
      result.candidates.every((candidate) => (candidate.offer.price?.amount ?? 0) <= 1000),
    ).toBe(true);
    expect(result.candidates.some((candidate) => candidate.fitAdvice?.result.pick)).toBe(true);
    expect(
      result.candidates.some((candidate) =>
        candidate.reasons.some((reason) => reason.includes("尺码建议")),
      ),
    ).toBe(true);
    expect(
      result.candidates.some((candidate) =>
        candidate.reasons.some((reason) => reason.includes("你购买过 日常制衣")),
      ),
    ).toBe(true);
    db.close();
  });

  it("近期购买过的同款会降权并标注", async () => {
    const { db, loaded } = setup();
    await withProfileAndHistory(loaded);

    const result = (await loaded.capabilities.call(
      "recommend.offers",
      { scene: "apparel", slot: "top", count: 10 },
      loaded.ctx,
    )) as OffersResult;
    const purchased = result.candidates.find(
      (candidate) => candidate.offer.id === "cat-shirt-oxford",
    );

    expect(purchased?.reasons).toContain("近期已购买近似同款");
    db.close();
  });

  it("生成整套搭配并控制总预算", async () => {
    const { db, loaded } = setup();
    await withProfileAndHistory(loaded);

    const result = (await loaded.capabilities.call(
      "recommend.outfits",
      { occasion: "work", season: "autumn", style: "minimal", budget: 3000, count: 2 },
      loaded.ctx,
    )) as OutfitsResult;

    expect(result.outfits.length).toBeGreaterThan(0);
    for (const outfit of result.outfits) {
      const slots = outfit.items.map((item) => item.slot);
      expect(new Set(slots).size).toBe(slots.length);
      expect(slots).toEqual(expect.arrayContaining(["top", "bottom", "shoes"]));
      const total = outfit.items.reduce((sum, item) => sum + (item.offer.price?.amount ?? 0), 0);
      expect(total).toBeLessThanOrEqual(3000);
    }
    db.close();
  });

  it("预算过滤后仍可返回空候选", async () => {
    const { db, loaded } = setup();
    await withProfileAndHistory(loaded);

    const result = (await loaded.capabilities.call(
      "recommend.offers",
      { scene: "apparel", budget: 100, count: 3 },
      loaded.ctx,
    )) as OffersResult;

    expect(result.candidates).toHaveLength(0);
    db.close();
  });

  it("非尺寸 pick 使用适配结论文案，且无品类包时不误计入推荐适配分", async () => {
    expect(formatPickReason({ kind: "size", label: "M", value: "M" })).toBe("尺码建议 M");
    expect(
      formatPickReason({ kind: "style_fit", label: "高度适配，推荐尝试", value: "recommended" }),
    ).toBe("适配结论：高度适配，推荐尝试");
    expect(formatPickReason({ kind: "other", label: "合适", value: "ok" })).toBe("适配建议：合适");

    const { db, loaded } = setup();
    const accessoryResult = (await loaded.capabilities.call(
      "recommend.offers",
      { slot: "accessory", count: 2 },
      loaded.ctx,
    )) as OffersResult;

    expect(accessoryResult.candidates.length).toBeGreaterThan(0);
    expect(accessoryResult.candidates.every((item) => item.fitAdvice === undefined)).toBe(true);
    db.close();
  });

  it("启用 wardrobe 时优先排序真实衣橱单品，衣橱为空时自动回退示例目录", async () => {
    const db = openDatabase(":memory:");
    const loaded = loadModules({
      modules: [profile, history, fitAdvisor, recommend, wardrobe],
      packs: [apparel, footwear],
      availablePorts: ["Repository"],
      createRepository: (_moduleId, tablePrefix) => createSqliteRepository(db, tablePrefix),
      logger: silentLogger,
    });
    runMigrations(
      db,
      [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
      silentLogger,
    );
    await withProfileAndHistory(loaded);

    const fallbackOffers = (await loaded.capabilities.call(
      "recommend.offers",
      { scene: "apparel", slot: "top", count: 2 },
      loaded.ctx,
    )) as OffersResult;
    expect(fallbackOffers.candidates.length).toBe(2);
    expect(fallbackOffers.candidates[0]?.reasons).not.toContain("来自我的衣橱");

    const saved = (await loaded.capabilities.call(
      "wardrobe.items.upsert",
      {
        category: "apparel",
        title: "我的定制羊绒针织衫",
        brand: "自购衣橱",
        measurements: { chestCm: 102, lengthCm: 67, shoulderWidthCm: 44, sizeLabel: "M" },
        tags: ["autumn", "work", "minimal"],
      },
      loaded.ctx,
    )) as { id: string };

    const wardrobeOffers = (await loaded.capabilities.call(
      "recommend.offers",
      { scene: "apparel", slot: "top", occasion: "work", season: "autumn", count: 3 },
      loaded.ctx,
    )) as OffersResult;
    expect(wardrobeOffers.candidates[0]?.offer.id).toBe(saved.id);
    expect(wardrobeOffers.candidates[0]?.reasons).toContain("来自我的衣橱");

    const outfits = (await loaded.capabilities.call(
      "recommend.outfits",
      { occasion: "work", season: "autumn", style: "minimal", count: 1 },
      loaded.ctx,
    )) as OutfitsResult;
    expect(
      outfits.outfits[0]?.items.some(
        (entry) => entry.slot === "top" && (entry.offer as { id?: string }).id === saved.id,
      ),
    ).toBe(true);

    db.close();
  });
});
