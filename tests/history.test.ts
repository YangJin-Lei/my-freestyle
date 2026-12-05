import { describe, expect, it } from "vitest";
import type { HistoryView, Logger, PurchaseRecord } from "../packages/core/src/index";
import history from "../packages/module-history/src/index";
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

function setup() {
  const db = openDatabase(":memory:");
  const loaded = loadModules({
    modules: [history],
    packs: [],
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

async function recordPurchase(
  loaded: ReturnType<typeof setup>["loaded"],
  input: { category: string; purchasedAt: string },
): Promise<PurchaseRecord> {
  return (await loaded.capabilities.call(
    "history.record_purchase",
    {
      offerId: `offer-${input.category}`,
      category: input.category,
      purchasedAt: input.purchasedAt,
      price: { amount: 199, currency: "CNY" },
      sizeLabel: "M",
    },
    loaded.ctx,
  )) as PurchaseRecord;
}

describe("history 持久化", () => {
  it("记录购买后可列出", async () => {
    const { db, loaded } = setup();

    const purchase = await recordPurchase(loaded, {
      category: "apparel",
      purchasedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(purchase.id).toBeTruthy();

    const view = (await loaded.capabilities.call("history.list", {}, loaded.ctx)) as HistoryView;
    expect(view.purchases).toHaveLength(1);
    expect(view.purchases[0]).toMatchObject({
      id: purchase.id,
      offerId: "offer-apparel",
      category: "apparel",
      sizeLabel: "M",
      source: "manual",
    });
    db.close();
  });

  it("手动录入可保存名称、品牌与尺码照片", async () => {
    const { db, loaded } = setup();

    const purchase = (await loaded.capabilities.call(
      "history.record_purchase",
      {
        category: "apparel",
        title: "羊毛大衣",
        brand: "示例品牌",
        sizeLabel: "L",
        sizeAssetId: "asset-size-1",
      },
      loaded.ctx,
    )) as PurchaseRecord;

    expect(purchase.offerId).toMatch(/^manual-/);
    expect(purchase).toMatchObject({
      title: "羊毛大衣",
      brand: "示例品牌",
      sizeLabel: "L",
      sizeAssetId: "asset-size-1",
    });

    const view = (await loaded.capabilities.call("history.list", {}, loaded.ctx)) as HistoryView;
    expect(view.purchases[0]).toMatchObject({
      title: "羊毛大衣",
      brand: "示例品牌",
      sizeAssetId: "asset-size-1",
    });
    db.close();
  });

  it("反馈继承购买记录的品类并支持按品类过滤", async () => {
    const { db, loaded } = setup();

    const purchase = await recordPurchase(loaded, {
      category: "apparel",
      purchasedAt: "2026-12-01T00:00:00.000Z",
    });
    await loaded.capabilities.call(
      "history.record_feedback",
      { purchaseId: purchase.id, feedback: "偏小", comment: "肩部偏紧" },
      loaded.ctx,
    );

    const all = (await loaded.capabilities.call("history.list", {}, loaded.ctx)) as HistoryView;
    expect(all.feedback).toHaveLength(1);
    expect(all.feedback[0]).toMatchObject({
      purchaseId: purchase.id,
      category: "apparel",
      offerId: "offer-apparel",
      feedback: "偏小",
    });

    const footwear = (await loaded.capabilities.call(
      "history.list",
      { category: "footwear" },
      loaded.ctx,
    )) as HistoryView;
    expect(footwear.purchases).toHaveLength(0);
    expect(footwear.feedback).toHaveLength(0);
    db.close();
  });

  it("购买记录不存在时拒绝反馈", async () => {
    const { db, loaded } = setup();

    await expect(
      loaded.capabilities.call(
        "history.record_feedback",
        { purchaseId: "missing", feedback: "偏小" },
        loaded.ctx,
      ),
    ).rejects.toThrow(/history_purchase_not_found:missing/);
    db.close();
  });

  it("记录购买时发布 PurchaseRecorded 事件", async () => {
    const { db, loaded } = setup();
    const payloads: unknown[] = [];
    loaded.events.on("PurchaseRecorded", (payload) => {
      payloads.push(payload);
    });

    await recordPurchase(loaded, {
      category: "apparel",
      purchasedAt: "2026-12-01T00:00:00.000Z",
    });

    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ offerId: "offer-apparel", category: "apparel" });
    db.close();
  });
});
