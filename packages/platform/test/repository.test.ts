import { describe, expect, it } from "vitest";
import { createSqliteRepository, openDatabase, type SqliteDatabase } from "../src/index";

function createTestDb(): SqliteDatabase {
  const db = openDatabase(":memory:");
  db.exec("CREATE TABLE test_items (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return db;
}

describe("createSqliteRepository", () => {
  it("读写本模块前缀的表", async () => {
    const db = createTestDb();
    const repository = createSqliteRepository(db, "test_");

    await repository.run("INSERT INTO test_items (id, value) VALUES (?, ?)", ["a", "1"]);

    expect(await repository.get("SELECT value FROM test_items WHERE id = ?", ["a"])).toEqual({
      value: "1",
    });
    expect(await repository.all("SELECT id, value FROM test_items")).toEqual([
      { id: "a", value: "1" },
    ]);
    db.close();
  });

  it("支持带 ON CONFLICT 的 upsert", async () => {
    const db = createTestDb();
    const repository = createSqliteRepository(db, "test_");

    await repository.run("INSERT INTO test_items (id, value) VALUES (?, ?)", ["a", "1"]);
    await repository.run(
      `INSERT INTO test_items (id, value) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET value = excluded.value`,
      ["a", "2"],
    );

    expect(await repository.get("SELECT value FROM test_items WHERE id = ?", ["a"])).toEqual({
      value: "2",
    });
    db.close();
  });

  it("拒绝访问其他前缀的表", async () => {
    const db = createTestDb();
    const repository = createSqliteRepository(db, "test_");

    await expect(repository.all("SELECT * FROM profile_domains")).rejects.toThrow(
      /repository_table_forbidden:profile_domains:test_/,
    );
    await expect(repository.run("UPDATE other_items SET value = ?", ["x"])).rejects.toThrow(
      /repository_table_forbidden:other_items:test_/,
    );
    db.close();
  });

  it("事务失败时回滚", async () => {
    const db = createTestDb();
    const repository = createSqliteRepository(db, "test_");

    await expect(
      repository.transaction(async (transaction) => {
        await transaction.run("INSERT INTO test_items (id, value) VALUES (?, ?)", ["b", "2"]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(
      await repository.get("SELECT value FROM test_items WHERE id = ?", ["b"]),
    ).toBeUndefined();
    db.close();
  });

  it("事务期间其他查询串行等待，不交错进事务", async () => {
    const db = createTestDb();
    const repository = createSqliteRepository(db, "test_");
    const order: string[] = [];

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const tx = repository.transaction(async (transaction) => {
      await transaction.run("INSERT INTO test_items (id, value) VALUES (?, ?)", ["a", "1"]);
      order.push("tx-open");
      await gate;
      order.push("tx-close");
    });
    await Promise.resolve();

    const outside = repository
      .run("INSERT INTO test_items (id, value) VALUES (?, ?)", ["b", "2"])
      .then(() => order.push("outside"));

    release();
    await Promise.all([tx, outside]);

    expect(order).toEqual(["tx-open", "tx-close", "outside"]);
    expect(await repository.all("SELECT id FROM test_items ORDER BY id")).toEqual([
      { id: "a" },
      { id: "b" },
    ]);
    db.close();
  });

  it("嵌套事务被拒绝", async () => {
    const db = createTestDb();
    const repository = createSqliteRepository(db, "test_");

    await expect(
      repository.transaction(async (transaction) => {
        await transaction.transaction(async () => undefined);
      }),
    ).rejects.toThrow("repository_nested_transaction");
    db.close();
  });
});
