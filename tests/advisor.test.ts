import { describe, expect, it } from "vitest";
import type { Logger } from "../packages/core/src/index";
import fitAdvisor from "../packages/module-fit-advisor/src/index";
import history from "../packages/module-history/src/index";
import profile from "../packages/module-profile/src/index";
import apparel from "../packages/pack-apparel/src/index";
import footwear from "../packages/pack-footwear/src/index";
import hair from "../packages/pack-hair/src/index";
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

const apparelOffer = {
  kind: "product" as const,
  id: "offer-shirt",
  category: "apparel",
  title: "宽松棉质衬衫",
  brand: "示例服饰",
  sizeChart: {
    unit: "cm" as const,
    rows: [
      {
        label: "M",
        measurements: { chestCm: 108, waistCm: 100, hipCm: 106, shoulderWidthCm: 44 },
      },
      {
        label: "L",
        measurements: { chestCm: 112, waistCm: 104, hipCm: 110, shoulderWidthCm: 45.5 },
      },
    ],
  },
  images: [],
  attributes: {},
};

const footwearOffer = {
  kind: "product" as const,
  id: "offer-shoe",
  category: "footwear",
  title: "日常跑鞋",
  brand: "示例运动",
  sizeChart: {
    unit: "cm" as const,
    rows: [
      { label: "40", measurements: { lengthCm: 25 } },
      { label: "41", measurements: { lengthCm: 25.8 } },
    ],
  },
  images: [],
  attributes: {},
};

function setup() {
  const db = openDatabase(":memory:");
  const loaded = loadModules({
    modules: [profile, history, fitAdvisor],
    packs: [apparel, footwear, hair],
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

async function fillBody(loaded: ReturnType<typeof setup>["loaded"]) {
  await loaded.capabilities.call(
    "profile.update",
    {
      domain: "body",
      data: {
        heightCm: 175,
        weightKg: 70,
        chestCm: 104,
        waistCm: 96,
        hipCm: 102,
        shoulderWidthCm: 44,
      },
    },
    loaded.ctx,
  );
}

describe("fit.recommend", () => {
  it("结合个人数据与尺码表推荐尺码", async () => {
    const { db, loaded } = setup();
    await fillBody(loaded);

    const advice = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "apparel", offer: apparelOffer },
      loaded.ctx,
    )) as {
      result: {
        score: number;
        confidence: number;
        pick?: { label: string };
        reasons: { code: string }[];
      };
    };

    expect(advice.result.pick?.label).toBe("M");
    expect(advice.result.score).toBeGreaterThan(0.5);
    expect(advice.result.reasons.some((reason) => reason.code === "apparel.size_match")).toBe(true);
    db.close();
  });

  it("缺少身体数据时给出明确理由", async () => {
    const { db, loaded } = setup();

    const advice = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "apparel", offer: apparelOffer },
      loaded.ctx,
    )) as { result: { score: number; reasons: { code: string }[] } };

    expect(advice.result.score).toBe(0);
    expect(advice.result.reasons[0]?.code).toBe("apparel.body_missing");
    db.close();
  });

  it("鞋类按脚长与尺码表推荐", async () => {
    const { db, loaded } = setup();
    await loaded.capabilities.call(
      "profile.update",
      { domain: "foot", data: { lengthMm: 250 } },
      loaded.ctx,
    );

    const advice = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "footwear", offer: footwearOffer },
      loaded.ctx,
    )) as { result: { pick?: { label: string } } };

    expect(advice.result.pick?.label).toBe("41");
    db.close();
  });

  it("参考同品牌历史反馈并提高置信度", async () => {
    const { db, loaded } = setup();
    await fillBody(loaded);

    const before = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "apparel", offer: apparelOffer },
      loaded.ctx,
    )) as { result: { confidence: number } };

    const purchase = (await loaded.capabilities.call(
      "history.record_purchase",
      { offerId: apparelOffer.id, category: "apparel" },
      loaded.ctx,
    )) as { id: string };
    await loaded.capabilities.call(
      "history.record_feedback",
      { purchaseId: purchase.id, brand: apparelOffer.brand, feedback: "偏大" },
      loaded.ctx,
    );

    const after = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "apparel", offer: apparelOffer },
      loaded.ctx,
    )) as { result: { confidence: number; reasons: { code: string }[] } };

    expect(after.result.confidence).toBeGreaterThan(before.result.confidence);
    expect(after.result.reasons.some((reason) => reason.code === "fit.feedback_used")).toBe(true);
    db.close();
  });

  it("品类包缺失时返回明确理由", async () => {
    const { db, loaded } = setup();

    const advice = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "accessory", offer: { ...apparelOffer, category: "accessory" } },
      loaded.ctx,
    )) as { result: { reasons: { code: string }[] } };

    expect(advice.result.reasons[0]?.code).toBe("fit.pack_missing");
    db.close();
  });

  it("hair 品类包接入 fit-advisor：完整读取 head_face 扩展字段且不被强拼尺寸反馈文案", async () => {
    const { db, loaded } = setup();
    await loaded.capabilities.call(
      "profile.update",
      {
        domain: "head_face",
        data: {
          faceShape: "square",
          headCircumferenceCm: 56,
          hairDensity: "medium",
          hairTexture: "normal",
          hairline: "normal",
          crownHeight: "normal",
        },
      },
      loaded.ctx,
    );

    const hairOffer = {
      kind: "service" as const,
      id: "hair-french-bob",
      category: "hair",
      title: "法式刘海修饰中长层次",
      provider: "示例造型室",
      images: [],
      attributes: {
        length: "medium",
        hasBangs: true,
        bangsType: "french",
        layering: "medium",
        volume: "natural",
        cheekboneCoverage: true,
        maintenanceDifficulty: "low",
      },
    };

    const before = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "hair", offer: hairOffer },
      loaded.ctx,
    )) as {
      result: {
        score: number;
        confidence: number;
        pick?: { kind: string; value: string };
        reasons: { code: string; message: string }[];
      };
    };

    expect(before.result.pick?.kind).toBe("style_fit");
    expect(before.result.pick?.value).toBe("recommended");
    expect(before.result.confidence).toBeGreaterThan(0.8);

    const purchase = (await loaded.capabilities.call(
      "history.record_purchase",
      { offerId: hairOffer.id, category: "hair", title: hairOffer.title },
      loaded.ctx,
    )) as { id: string };
    await loaded.capabilities.call(
      "history.record_feedback",
      {
        purchaseId: purchase.id,
        brand: hairOffer.provider,
        feedback: "显脸大",
      },
      loaded.ctx,
    );

    const after = (await loaded.capabilities.call(
      "fit.recommend",
      { category: "hair", offer: hairOffer },
      loaded.ctx,
    )) as {
      result: {
        score: number;
        reasons: { code: string; message: string }[];
      };
    };

    expect(after.result.score).toBeLessThan(before.result.score);
    expect(
      after.result.reasons.some((reason) => reason.code === "hair.history_negative_penalty"),
    ).toBe(true);
    expect(after.result.reasons.some((reason) => reason.code === "fit.feedback_used")).toBe(false);
    expect(after.result.reasons.some((reason) => reason.message.includes("偏小/紧"))).toBe(false);
    db.close();
  });
});
