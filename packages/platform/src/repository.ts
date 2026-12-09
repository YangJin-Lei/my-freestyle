import type { Repository } from "@freestyle/core";
import type { SqliteDatabase } from "./db";
import {
  assertNoOpenTransaction,
  markTransactionClosed,
  markTransactionOpen,
  withDbLock,
} from "./db-lock";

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

export function createSqliteRepository(db: SqliteDatabase, tablePrefix: string): Repository {
  const repository: Repository = {
    async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      assertTableScope(sql, tablePrefix);
      return withDbLock(db, () => db.prepare(sql).all(...params) as T[]);
    },
    async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
      assertTableScope(sql, tablePrefix);
      return withDbLock(db, () => db.prepare(sql).get(...params) as T | undefined);
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<void> {
      assertTableScope(sql, tablePrefix);
      await withDbLock(db, () => db.prepare(sql).run(...params));
    },
    async transaction<T>(work: (repository: Repository) => Promise<T>): Promise<T> {
      return withDbLock(db, async () => {
        assertNoOpenTransaction(db);
        db.exec("BEGIN");
        markTransactionOpen(db);
        try {
          const result = await work(repository);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // 事务可能已因 COMMIT 失败而不可回滚，保留原始错误。
          }
          throw error;
        } finally {
          markTransactionClosed(db);
        }
      });
    },
  };
  return repository;
}

export function unavailableRepository(moduleId: string): Repository {
  const fail = (): never => {
    throw new Error(`repository_unavailable:${moduleId}`);
  };
  return {
    all: async () => fail(),
    get: async () => fail(),
    run: async () => fail(),
    transaction: async () => fail(),
  };
}
