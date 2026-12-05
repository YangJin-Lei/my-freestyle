import type { Repository } from "@freestyle/core";
import type { SqliteDatabase } from "./db";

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
      return db.prepare(sql).all(...params) as T[];
    },
    async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
      assertTableScope(sql, tablePrefix);
      return db.prepare(sql).get(...params) as T | undefined;
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<void> {
      assertTableScope(sql, tablePrefix);
      db.prepare(sql).run(...params);
    },
    async transaction<T>(work: (repository: Repository) => Promise<T>): Promise<T> {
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
