import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  AnyCapability,
  Ctx,
  PackRegistry,
  PortRegistry,
  Repository,
  SqlMigration,
} from "@freestyle/sdk";
import { describe, expect, it } from "vitest";
import valueScore, {
  evaluateValueScore,
  type ListPriceSnapshotsOutput,
  type PriceSnapshot,
  type ValueScoreOutput,
  valueScoreMigrations,
} from "../src/index";

const FROM_LIKE = /\b(?:from|into|join)\s+("?)([a-z_][a-z0-9_]*)\1/gi;
const UPDATE_TABLE = /\bupdate\s+("?)([a-z_][a-z0-9_]*)\1\s+set\b/gi;

function assertTableScope(sql: string, tablePrefix: string): void {
  const tables = [
    ...[...sql.matchAll(FROM_LIKE)].map((match) => match[2] ?? ""),
    ...[...sql.matchAll(UPDATE_TABLE)].map((match) => match[2] ?? ""),
  ];
  for (const table of tables) {
    if (!table.startsWith(tablePrefix)) {
      throw new Error(`repository_table_forbidden:${table}:${tablePrefix}`);
    }
  }
}

function createMemoryRepository(db: DatabaseSync, tablePrefix: string): Repository {
  const repository: Repository = {
    async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      assertTableScope(sql, tablePrefix);
      return db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
    },
    async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
      assertTableScope(sql, tablePrefix);
      return db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<void> {
      assertTableScope(sql, tablePrefix);
      db.prepare(sql).run(...(params as SQLInputValue[]));
    },
    async transaction<T>(work: (tx: Repository) => Promise<T>): Promise<T> {
      db.exec("BEGIN");
      try {
        const result = await work(repository);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return repository;
}

function runModuleMigrations(
  db: DatabaseSync,
  moduleId: string,
  migrations: readonly SqlMigration[],
): void {
  db.exec(`CREATE TABLE IF NOT EXISTS module_migrations (
    module_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (module_id, version)
  )`);

  const currentRow = db
    .prepare("SELECT MAX(version) AS version FROM module_migrations WHERE module_id = ?")
    .get(moduleId) as { version: number | null } | undefined;
  const current = currentRow?.version ?? 0;

  for (const migration of [...migrations]
    .sort((left, right) => left.version - right.version)
    .filter((item) => item.version > current)) {
    db.exec("BEGIN");
    try {
      for (const statement of migration.up) {
        db.exec(statement);
      }
      db.prepare(
        "INSERT INTO module_migrations (module_id, version, applied_at) VALUES (?, ?, ?)",
      ).run(moduleId, migration.version, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

function setupHarness() {
  const db = new DatabaseSync(":memory:");
  const tablePrefix = valueScore.manifest.storage?.tablePrefix ?? "value_";
  const repository = createMemoryRepository(db, tablePrefix);
  runModuleMigrations(db, valueScore.manifest.id, valueScore.migrations ?? []);

  const capabilities = new Map<string, AnyCapability>();
  const emitted: Array<{ name: string; payload: unknown }> = [];
  let clockMs = Date.parse("2026-12-13T10:00:00.000Z");

  valueScore.register({
    repository,
    packs: { get: () => undefined, list: () => [] } as PackRegistry,
    ports: { get: () => undefined } as PortRegistry,
    capability(cap) {
      capabilities.set(cap.id, cap);
    },
    on: () => undefined,
    scorer: () => undefined,
    filter: () => undefined,
  });

  const ctx: Ctx = {
    call: async (id, input) => await call(id, input),
    emit: (name, payload) => emitted.push({ name, payload }),
    now: () => {
      clockMs += 1000;
      return new Date(clockMs);
    },
  };

  async function call<T>(id: string, rawInput: unknown): Promise<T> {
    const cap = capabilities.get(id);
    if (!cap) {
      throw new Error(`capability_not_found:${id}`);
    }
    const parsedInput = cap.input.parse(rawInput);
    const result = await cap.handler(parsedInput, ctx);
    return cap.output.parse(result) as T;
  }

  return { db, repository, capabilities, emitted, call };
}

describe("module-value-score", () => {
  it("声明正确的模块清单、表前缀与风险级别", () => {
    const { db, capabilities } = setupHarness();

    expect(valueScore.manifest.id).toBe("value_score");
    expect(valueScore.manifest.storage?.tablePrefix).toBe("value_");
    expect(valueScore.manifest.requires.ports).toEqual(["Repository"]);

    expect(capabilities.get("value.snapshot.record")?.risk).toBe("write");
    expect(capabilities.get("value.snapshot.list")?.risk).toBe("read");
    expect(capabilities.get("value.score")?.risk).toBe("read");

    db.close();
  });

  it("迁移具有幂等性，且仅创建 value_ 前缀表", async () => {
    const { db, call } = setupHarness();

    const snap = await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "sku-coat-1",
      category: "outerwear",
      priceAmount: 599,
      currency: "cny",
    });
    expect(snap.currency).toBe("CNY");

    runModuleMigrations(db, valueScore.manifest.id, valueScoreMigrations);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'module_migrations' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((row) => row.name)).toEqual(["value_price_snapshots"]);

    const listed = await call<ListPriceSnapshotsOutput>("value.snapshot.list", {
      itemKey: "sku-coat-1",
    });
    expect(listed.snapshots).toHaveLength(1);
    db.close();
  });

  it("拒绝跨表前缀访问非 value_ 表", async () => {
    const { db, repository } = setupHarness();
    await expect(repository.all("SELECT * FROM wardrobe_items")).rejects.toThrow(
      /repository_table_forbidden:wardrobe_items:value_/,
    );
    db.close();
  });

  it("支持多币种价格快照记录与同币种趋势统计（不混算汇率）", async () => {
    const { db, call, emitted } = setupHarness();

    await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "sneaker-alpha",
      title: "Alpha Runner",
      brand: "Apex",
      category: "footwear",
      priceAmount: 800,
      currency: "CNY",
      recordedAt: "2026-10-01T00:00:00.000Z",
    });
    await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "sneaker-alpha",
      title: "Alpha Runner",
      brand: "Apex",
      category: "footwear",
      priceAmount: 600,
      currency: "CNY",
      recordedAt: "2026-11-01T00:00:00.000Z",
    });
    await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "sneaker-alpha",
      title: "Alpha Runner",
      brand: "Apex",
      category: "footwear",
      priceAmount: 700,
      currency: "CNY",
      recordedAt: "2026-12-01T00:00:00.000Z",
    });
    // 写入同 itemKey 的 USD 快照，验证混合币种不会污染 CNY 统计
    await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "sneaker-alpha",
      title: "Alpha Runner",
      brand: "Apex",
      category: "footwear",
      priceAmount: 100,
      currency: "USD",
      recordedAt: "2026-11-15T00:00:00.000Z",
    });

    const mixed = await call<ListPriceSnapshotsOutput>("value.snapshot.list", {
      itemKey: "sneaker-alpha",
    });
    expect(mixed.mixedCurrencies).toBe(true);
    expect(mixed.currency).toBe("CNY");
    expect(mixed.minPrice).toBe(600);
    expect(mixed.maxPrice).toBe(800);
    expect(mixed.avgPrice).toBe(700);
    expect(mixed.latestPrice).toBe(700);
    expect(mixed.currentPercentile).toBe(50);
    expect(mixed.byCurrency.USD).toMatchObject({
      currency: "USD",
      sampleCount: 1,
      minPrice: 100,
      maxPrice: 100,
      avgPrice: 100,
    });

    const usdOnly = await call<ListPriceSnapshotsOutput>("value.snapshot.list", {
      itemKey: "sneaker-alpha",
      currency: "usd",
      currentPrice: 80,
    });
    expect(usdOnly.mixedCurrencies).toBe(false);
    expect(usdOnly.snapshots).toHaveLength(1);
    expect(usdOnly.currentPercentile).toBe(0);

    const byBrandCategory = await call<ListPriceSnapshotsOutput>("value.snapshot.list", {
      brand: "Apex",
      category: "footwear",
      currency: "CNY",
      currentPrice: 650,
    });
    expect(byBrandCategory.currentPercentile).toBe(25);
    expect(emitted).toHaveLength(4);
    db.close();
  });

  it("结合历史价位、CPW 与合身度加权计算确定性性价比评分，并在高合身风险时提示闲置拉高 CPW", async () => {
    const { db, call } = setupHarness();

    await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "shirt-oxford",
      category: "apparel",
      priceAmount: 399,
      currency: "CNY",
      recordedAt: "2026-11-01T00:00:00.000Z",
    });
    await call<PriceSnapshot>("value.snapshot.record", {
      itemKey: "shirt-oxford",
      category: "apparel",
      priceAmount: 199,
      currency: "CNY",
      recordedAt: "2026-12-01T00:00:00.000Z",
    });

    // 同等低价下，高合身度得分显著高于低合身度得分
    const goodFit = await call<ValueScoreOutput>("value.score", {
      itemKey: "shirt-oxford",
      category: "apparel",
      priceAmount: 199,
      currency: "CNY",
      fitScore: 0.9,
      fitConfidence: 0.85,
      brandFeedback: [{ feedback: "合身", bias: 0 }],
    });

    const riskyFit = await call<ValueScoreOutput>("value.score", {
      itemKey: "shirt-oxford",
      category: "apparel",
      priceAmount: 199,
      currency: "CNY",
      fitScore: 0.25,
      fitConfidence: 0.9,
      brandFeedback: [{ feedback: "偏小", bias: -1 }],
    });

    expect(goodFit.breakdown.fitRiskHigh).toBe(false);
    expect(goodFit.breakdown.history.sampleCount).toBe(2);
    expect(goodFit.verdict).toBe("great_value");
    expect(goodFit.score).toBeGreaterThan(80);

    expect(riskyFit.breakdown.fitRiskHigh).toBe(true);
    expect(riskyFit.breakdown.effectiveCpw).toBeGreaterThan(riskyFit.breakdown.nominalCpw);
    expect(riskyFit.score).toBeLessThan(goodFit.score - 25);
    expect(riskyFit.verdict).not.toBe("great_value");
    expect(
      riskyFit.reasons.some((reason) => reason.message.includes("便宜但不合身会导致闲置拉高 CPW")),
    ).toBe(true);

    // 确定性验证：相同输入在纯函数中产出严格一致结果
    const replay = evaluateValueScore(
      {
        itemKey: "shirt-oxford",
        category: "apparel",
        priceAmount: 199,
        currency: "CNY",
        fitScore: 0.9,
        fitConfidence: 0.85,
        brandFeedback: [{ feedback: "合身", bias: 0 }],
      },
      (
        await call<ListPriceSnapshotsOutput>("value.snapshot.list", {
          itemKey: "shirt-oxford",
          currency: "CNY",
        })
      ).snapshots,
    );
    expect(replay).toEqual(goodFit);

    db.close();
  });

  it("无历史快照与合身信息时优雅降级，并兼容发型服务等周期维度", async () => {
    const { db, call } = setupHarness();

    const degraded = await call<ValueScoreOutput>("value.score", {
      category: "hair",
      priceAmount: 180,
      currency: "CNY",
      maintenanceDays: 45,
    });

    expect(degraded.breakdown.history.sampleCount).toBe(0);
    expect(degraded.breakdown.pricePositionScore).toBe(50);
    expect(degraded.breakdown.fitAlignmentScore).toBe(60);
    expect(degraded.breakdown.expectedUses).toBe(45);
    expect(degraded.breakdown.nominalCpw).toBe(4);
    expect(degraded.breakdown.unitLabel).toBe("天维持");
    expect(degraded.reasons.some((reason) => reason.code === "value.history_missing")).toBe(true);
    expect(degraded.reasons.some((reason) => reason.code === "value.fit_neutral")).toBe(true);

    // 拦截非法入参
    await expect(
      call("value.snapshot.record", {
        itemKey: "",
        category: "apparel",
        priceAmount: 100,
      }),
    ).rejects.toThrow();
    await expect(
      call("value.score", {
        category: "apparel",
        priceAmount: -50,
      }),
    ).rejects.toThrow();

    db.close();
  });
});
