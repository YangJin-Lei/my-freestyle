import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { access, cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SqliteDatabase } from "./db";

export interface ExportSummary {
  readonly path: string;
  readonly tables: readonly string[];
  readonly tableRows: Readonly<Record<string, number>>;
  readonly assetsCopied: number;
}

export interface WipeFailure {
  readonly path: string;
  readonly error: string;
}

export interface WipeSummary {
  readonly removed: readonly string[];
  readonly failed: readonly WipeFailure[];
}

const SYSTEM_TABLES = new Set(["module_migrations"]);

function listTables(db: SqliteDatabase): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((row) => row.name).filter((name) => !name.startsWith("sqlite_"));
}

export function serverLockPath(dataDir: string): string {
  return join(dataDir, "server.pid");
}

export function writeServerLock(dataDir: string): void {
  writeFileSync(serverLockPath(dataDir), `${process.pid}\n`, { encoding: "utf8" });
}

export function clearServerLock(dataDir: string): void {
  try {
    unlinkSync(serverLockPath(dataDir));
  } catch {
    // 锁文件已不存在时忽略。
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 若 dataDir 上有存活的 serve 进程锁，则拒绝破坏性操作。 */
export function assertServerNotRunning(dataDir: string): void {
  const path = serverLockPath(dataDir);
  if (!existsSync(path)) {
    return;
  }
  const raw = readFileSync(path, "utf8").trim();
  const pid = Number(raw);
  if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) {
    throw new Error(`wipe_refused_server_running:${pid}`);
  }
  clearServerLock(dataDir);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function removePath(path: string): Promise<WipeFailure | undefined> {
  try {
    await rm(path, { recursive: true, force: true });
  } catch (error) {
    return { path, error: error instanceof Error ? error.message : String(error) };
  }
  if (await pathExists(path)) {
    return { path, error: "still_exists" };
  }
  return undefined;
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
 * 清除全部用户数据：数据库文件（含 WAL/SHM）、assets 与默认 exports 目录。
 * 调用方必须先关闭数据库连接（Windows 上文件被占用无法删除）。
 * 若 serve 仍在运行（server.pid 存活）则直接拒绝。
 * 不触碰 config.toml 与 secrets.json。
 */
export async function wipeData(databasePath: string, dataDir: string): Promise<WipeSummary> {
  assertServerNotRunning(dataDir);

  const candidates = [
    databasePath,
    `${databasePath}-wal`,
    `${databasePath}-shm`,
    join(dataDir, "assets"),
    join(dataDir, "exports"),
  ];

  const removed: string[] = [];
  const failed: WipeFailure[] = [];

  for (const path of candidates) {
    if (!(await pathExists(path))) {
      continue;
    }
    const failure = await removePath(path);
    if (failure) {
      failed.push(failure);
    } else {
      removed.push(path);
    }
  }

  if (await pathExists(databasePath)) {
    throw new Error(
      `wipe_db_failed:${failed.find((item) => item.path === databasePath)?.error ?? "still_exists"}`,
    );
  }

  return { removed, failed };
}
