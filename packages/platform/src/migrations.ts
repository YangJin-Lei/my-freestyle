import type { Logger, SqlMigration } from "@freestyle/core";
import type { SqliteDatabase } from "./db";

export interface MigrationSource {
  readonly id: string;
  readonly migrations: readonly SqlMigration[];
}

export const platformMigrations: readonly SqlMigration[] = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS modules (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        loaded_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        payload TEXT,
        result TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        adapter TEXT NOT NULL,
        action TEXT NOT NULL,
        data_classes TEXT NOT NULL,
        detail TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    up: [
      `CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS assets_sha256 ON assets (sha256)`,
    ],
  },
];

export function runMigrations(
  db: SqliteDatabase,
  sources: readonly MigrationSource[],
  logger: Logger,
): void {
  db.exec(`CREATE TABLE IF NOT EXISTS module_migrations (
    module_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (module_id, version)
  )`);

  for (const source of sources) {
    const row = db
      .prepare("SELECT MAX(version) AS version FROM module_migrations WHERE module_id = ?")
      .get(source.id) as { version: number | null } | undefined;
    const current = row?.version ?? 0;
    const pending = [...source.migrations]
      .sort((left, right) => left.version - right.version)
      .filter((migration) => migration.version > current);

    for (const migration of pending) {
      const apply = db.transaction(() => {
        for (const statement of migration.up) {
          db.exec(statement);
        }
        db.prepare(
          "INSERT INTO module_migrations (module_id, version, applied_at) VALUES (?, ?, ?)",
        ).run(source.id, migration.version, new Date().toISOString());
      });
      apply();
      logger.info(`migration_applied ${source.id}@${migration.version}`);
    }
  }
}
