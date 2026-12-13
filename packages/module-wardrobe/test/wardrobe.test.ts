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
import wardrobe, {
  type WardrobeItem,
  type WardrobeItemsListOutput,
  type WardrobeOutfit,
  type WardrobeOutfitsListOutput,
  wardrobeMigrations,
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
  const tablePrefix = wardrobe.manifest.storage?.tablePrefix ?? "wardrobe_";
  const repository = createMemoryRepository(db, tablePrefix);
  runModuleMigrations(db, wardrobe.manifest.id, wardrobe.migrations ?? []);

  const capabilities = new Map<string, AnyCapability>();
  const emitted: Array<{ name: string; payload: unknown }> = [];
  let clockMs = Date.parse("2026-12-13T10:00:00.000Z");

  const emptyPacks = {
    get: () => undefined,
    list: () => [],
  } as PackRegistry;
  const emptyPorts: PortRegistry = {
    get: () => undefined,
  };

  wardrobe.register({
    repository,
    packs: emptyPacks,
    ports: emptyPorts,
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

describe("module-wardrobe", () => {
  it("声明正确的模块清单、表前缀与风险级别", () => {
    const { db, capabilities } = setupHarness();

    expect(wardrobe.manifest.id).toBe("wardrobe");
    expect(wardrobe.manifest.storage?.tablePrefix).toBe("wardrobe_");
    expect(wardrobe.manifest.requires.ports).toEqual(["Repository"]);

    expect(capabilities.get("wardrobe.items.list")?.risk).toBe("read");
    expect(capabilities.get("wardrobe.items.upsert")?.risk).toBe("write");
    expect(capabilities.get("wardrobe.items.delete")?.risk).toBe("write");
    expect(capabilities.get("wardrobe.outfits.list")?.risk).toBe("read");
    expect(capabilities.get("wardrobe.outfits.upsert")?.risk).toBe("write");
    expect(capabilities.get("wardrobe.outfits.delete")?.risk).toBe("write");

    db.close();
  });

  it("迁移具有幂等性，且仅创建 wardrobe_ 前缀表", async () => {
    const { db, call } = setupHarness();

    const created = await call<WardrobeItem>("wardrobe.items.upsert", {
      category: "top",
      title: "纯棉白T恤",
    });

    runModuleMigrations(db, wardrobe.manifest.id, wardrobeMigrations);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'module_migrations' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((row) => row.name)).toEqual(["wardrobe_items", "wardrobe_outfits"]);

    const list = await call<WardrobeItemsListOutput>("wardrobe.items.list", {});
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.id).toBe(created.id);

    db.close();
  });

  it("拒绝跨表前缀访问非 wardrobe_ 表", async () => {
    const { db, repository } = setupHarness();
    await expect(repository.all("SELECT * FROM history_purchases")).rejects.toThrow(
      /repository_table_forbidden:history_purchases:wardrobe_/,
    );
    db.close();
  });

  it("支持单品的完整增删改查、JSON 字段持久化与过滤排序", async () => {
    const { db, call, emitted } = setupHarness();

    const coat = await call<WardrobeItem>("wardrobe.items.upsert", {
      category: "outerwear",
      title: "羊毛大衣 50%羊绒",
      brand: "Freestyle Studio",
      sourceUrl: "https://example.com/items/coat-1",
      assetId: "asset-coat-1",
      measurements: {
        lengthCm: 108,
        chestCm: 114,
        shoulderWidthCm: 46,
        sleeveLengthCm: 62,
        sizeLabel: "L",
        sizeChart: [{ label: "L", measurements: { chestCm: 114, lengthCm: 108 } }],
      },
      proportion: {
        widthRatio: 0.42,
        heightRatio: 0.56,
        anchorX: 0.5,
        anchorY: 0.25,
        metrics: { hemRatio: 0.68 },
      },
      tags: ["冬季", "通勤", "冬季"],
      notes: "适合叠穿高领毛衣",
    });

    expect(coat.tags).toEqual(["冬季", "通勤"]);
    expect(coat.measurements.lengthCm).toBe(108);
    expect(coat.measurements.sizeChart?.[0]?.label).toBe("L");
    expect(coat.proportion?.anchorY).toBe(0.25);

    const sneakers = await call<WardrobeItem>("wardrobe.items.upsert", {
      category: "shoes",
      title: "复古跑鞋",
      brand: "Runner",
      tags: ["运动"],
    });

    // 更新 coat，验证保留 createdAt 且更新 updatedAt 与顺序置顶
    const updatedCoat = await call<WardrobeItem>("wardrobe.items.upsert", {
      id: coat.id,
      category: "outerwear",
      title: "羊毛大衣 50%羊绒（修改版）",
      brand: "Freestyle Studio",
      assetId: "asset-coat-2",
      measurements: {
        lengthCm: 110,
        chestCm: 116,
      },
      tags: ["冬季"],
    });

    expect(updatedCoat.createdAt).toBe(coat.createdAt);
    expect(updatedCoat.updatedAt > coat.updatedAt).toBe(true);
    expect(updatedCoat.proportion).toBeUndefined();

    const all = await call<WardrobeItemsListOutput>("wardrobe.items.list", {});
    expect(all.items.map((item) => item.id)).toEqual([coat.id, sneakers.id]);
    expect(all.items[0]?.assetId).toBe("asset-coat-2");

    const byCategory = await call<WardrobeItemsListOutput>("wardrobe.items.list", {
      category: "shoes",
    });
    expect(byCategory.items).toHaveLength(1);
    expect(byCategory.items[0]?.id).toBe(sneakers.id);

    // 含 LIKE 通配符 % 的关键词精确转义过滤
    const byWildcard = await call<WardrobeItemsListOutput>("wardrobe.items.list", {
      query: "50%",
    });
    expect(byWildcard.items.map((item) => item.id)).toEqual([coat.id]);

    const del = await call<{ id: string; deleted: boolean }>("wardrobe.items.delete", {
      id: sneakers.id,
    });
    expect(del).toEqual({ id: sneakers.id, deleted: true });

    const delMissing = await call<{ id: string; deleted: boolean }>("wardrobe.items.delete", {
      id: "non-existent",
    });
    expect(delMissing).toEqual({ id: "non-existent", deleted: false });

    const afterDelete = await call<WardrobeItemsListOutput>("wardrobe.items.list", {});
    expect(afterDelete.items.map((item) => item.id)).toEqual([coat.id]);

    expect(emitted.map((event) => event.name)).toEqual([
      "WardrobeItemUpserted",
      "WardrobeItemUpserted",
      "WardrobeItemUpserted",
      "WardrobeItemDeleted",
    ]);

    db.close();
  });

  it("支持搭配与线上镜子试穿方案的完整增删改查与 JSON 往返一致性", async () => {
    const { db, call, emitted } = setupHarness();

    const created = await call<WardrobeOutfit>("wardrobe.outfits.upsert", {
      name: "冬日通勤镜子试穿",
      scene: "mirror",
      personAssetId: "asset-person-1",
      calibration: {
        personHeightCm: 172,
        shoulderWidthCm: 42,
        topAnchor: { x: 0.5, y: 0.12 },
        bottomAnchor: { x: 0.5, y: 0.92 },
        shoulderLeft: { x: 0.38, y: 0.24 },
        shoulderRight: { x: 0.62, y: 0.24 },
        pixelsPerCm: 4.8,
      },
      layers: [
        {
          id: "layer-1",
          itemId: "item-top-1",
          x: 0.5,
          y: 0.34,
          widthRatio: 0.45,
          heightRatio: 0.38,
          scale: 1.05,
          zIndex: 1,
          visible: true,
        },
        {
          id: "layer-2",
          itemId: "item-bottom-1",
          x: 0.5,
          y: 0.68,
          widthRatio: 0.4,
          heightRatio: 0.42,
          zIndex: 0,
        },
      ],
      compositeAssetId: "asset-composite-1",
      previewAssetId: "asset-preview-1",
      notes: "镜子模式下比例微调",
    });

    expect(created.itemIds).toEqual(["item-top-1", "item-bottom-1"]);
    expect(created.calibration?.pixelsPerCm).toBe(4.8);
    expect(created.layers).toHaveLength(2);
    expect(created.compositeAssetId).toBe("asset-composite-1");
    expect(created.previewAssetId).toBe("asset-preview-1");

    const second = await call<WardrobeOutfit>("wardrobe.outfits.upsert", {
      name: "日常极简",
      scene: "outfit",
      layers: [{ itemId: "item-top-1", x: 0.5, y: 0.4 }],
    });

    const updated = await call<WardrobeOutfit>("wardrobe.outfits.upsert", {
      id: created.id,
      name: "冬日通勤镜子试穿 v2",
      scene: "mirror",
      personAssetId: "asset-person-1",
      calibration: created.calibration,
      layers: [
        {
          id: "layer-1",
          itemId: "item-top-1",
          x: 0.51,
          y: 0.35,
          scale: 1.1,
        },
      ],
      compositeAssetId: "asset-composite-2",
      previewAssetId: "asset-preview-2",
    });

    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt > created.updatedAt).toBe(true);
    expect(updated.itemIds).toEqual(["item-top-1"]);

    const mirrorOnly = await call<WardrobeOutfitsListOutput>("wardrobe.outfits.list", {
      scene: "mirror",
    });
    expect(mirrorOnly.outfits).toHaveLength(1);
    expect(mirrorOnly.outfits[0]).toEqual(updated);

    const all = await call<WardrobeOutfitsListOutput>("wardrobe.outfits.list", {});
    expect(all.outfits.map((outfit) => outfit.id)).toEqual([created.id, second.id]);

    const del = await call<{ id: string; deleted: boolean }>("wardrobe.outfits.delete", {
      id: created.id,
    });
    expect(del).toEqual({ id: created.id, deleted: true });
    expect(
      await call<{ id: string; deleted: boolean }>("wardrobe.outfits.delete", { id: created.id }),
    ).toEqual({ id: created.id, deleted: false });

    expect(emitted.at(-1)?.name).toBe("WardrobeOutfitDeleted");

    db.close();
  });

  it("拦截非法入参", async () => {
    const { db, call } = setupHarness();

    await expect(
      call("wardrobe.items.upsert", { category: "top", title: "   " }),
    ).rejects.toThrow();

    await expect(
      call("wardrobe.items.upsert", {
        category: "top",
        title: "衬衫",
        sourceUrl: "not-a-valid-url",
      }),
    ).rejects.toThrow();

    await expect(
      call("wardrobe.items.upsert", {
        category: "top",
        title: "衬衫",
        measurements: { chestCm: -10 },
      }),
    ).rejects.toThrow();

    await expect(
      call("wardrobe.outfits.upsert", {
        name: "坐标越界测试",
        layers: [{ itemId: "item-1", x: 1.5, y: 0.5 }],
      }),
    ).rejects.toThrow();

    await expect(
      call("wardrobe.outfits.upsert", {
        name: "非法场景",
        scene: "unknown_scene",
      }),
    ).rejects.toThrow();

    await expect(call("wardrobe.items.delete", { id: "" })).rejects.toThrow();
    await expect(call("wardrobe.outfits.delete", {})).rejects.toThrow();

    db.close();
  });
});
