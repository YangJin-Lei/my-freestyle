import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SqliteDatabase } from "./db";

export interface ExportSummary {
  readonly path: string;
  readonly tables: readonly string[];
  readonly tableRows: Readonly<Record<string, number>>;
  readonly assetsCopied: number;
}

export interface WipeSummary {
  readonly removed: readonly string[];
}

const SYSTEM_TABLES = new Set(["module_migrations"]);

function listTables(db: SqliteDatabase): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((row) => row.name).filter((name) => !name.startsWith("sqlite_"));
}

/**
 * 导出全部数据：export.json 包含所有表的行数据，assets/ 目录原样复制。
 * 输出到 <dataDir>/exports/freestyle-export-<timestamp>/ 或指定目录。
 */
export async function exportData(
  db: SqliteDatabase,
  dataDir: string,
  outDir?: string,
): Promise<ExportSummary> {
  const target =
    outDir ??
    join(dataDir, "exports", `freestyle-export-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  await mkdir(target, { recursive: true });

  const tables: Record<string, unknown[]> = {};
  const tableRows: Record<string, number> = {};
  for (const name of listTables(db)) {
    if (SYSTEM_TABLES.has(name)) {
      continue;
    }
    const rows = db.prepare(`SELECT * FROM "${name}"`).all();
    tables[name] = rows;
    tableRows[name] = rows.length;
  }

  await writeFile(
    join(target, "export.json"),
    `${JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), tables }, null, 2)}\n`,
  );

  let assetsCopied = 0;
  const assetsDir = join(dataDir, "assets");
  try {
    const entries = await readdir(assetsDir);
    for (const entry of entries) {
      await cp(join(assetsDir, entry), join(target, "assets", entry), { recursive: true });
      assetsCopied += 1;
    }
  } catch {
    // assets 目录不存在时视为 0 个资源。
  }

  return { path: target, tables: Object.keys(tables), tableRows, assetsCopied };
}

/**
 * 清除全部用户数据：数据库文件（含 WAL/SHM）与 assets 目录。
 * 调用方必须先关闭数据库连接（Windows 上文件被占用无法删除）。
 * 不触碰 config.toml 与 secrets.json。
 */
export async function wipeData(databasePath: string, dataDir: string): Promise<WipeSummary> {
  const removed: string[] = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    const path = `${databasePath}${suffix}`;
    try {
      await rm(path, { force: true });
      removed.push(path);
    } catch {
      // 单个文件删除失败不阻断其余清理，最后统一报告。
    }
  }
  try {
    await rm(join(dataDir, "assets"), { recursive: true, force: true });
    removed.push(join(dataDir, "assets"));
  } catch {
    // 同上。
  }
  return { removed };
}
