import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@freestyle/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  createConfirmationIssuer,
  exportData,
  openDatabase,
  platformMigrations,
  runMigrations,
  wipeData,
  writeServerLock,
} from "../src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "freestyle-transfer-"));
  tempDirs.push(dataDir);
  const dbPath = join(dataDir, "freestyle.db");
  const db = openDatabase(dbPath);
  runMigrations(db, [{ id: "platform", migrations: platformMigrations }], silentLogger);
  return { dataDir, dbPath, db };
}

describe("exportData / wipeData", () => {
  it("导出全部表与 assets，wipe 清除数据库、资产与默认 exports", async () => {
    const { dataDir, dbPath, db } = await setup();
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(
      "theme",
      "dark",
      new Date().toISOString(),
    );
    const { mkdir, writeFile: wf } = await import("node:fs/promises");
    await mkdir(join(dataDir, "assets"), { recursive: true });
    await wf(join(dataDir, "assets", "abc"), "fake-image");

    const summary = await exportData(db, dataDir);

    expect(summary.tableRows.settings).toBe(1);
    expect(summary.assetsCopied).toBe(1);
    const exported = JSON.parse(await readFile(join(summary.path, "export.json"), "utf8")) as {
      tables: { settings: { key: string }[] };
    };
    expect(exported.tables.settings[0]?.key).toBe("theme");
    expect(await readFile(join(summary.path, "assets", "abc"), "utf8")).toBe("fake-image");

    db.close();
    const wipe = await wipeData(dbPath, dataDir);
    expect(wipe.failed).toEqual([]);
    expect(wipe.removed).toEqual(
      expect.arrayContaining([dbPath, join(dataDir, "assets"), join(dataDir, "exports")]),
    );
    await expect(readFile(dbPath)).rejects.toThrow();
    await expect(readFile(join(dataDir, "assets", "abc"))).rejects.toThrow();
    await expect(readFile(join(summary.path, "export.json"))).rejects.toThrow();
  });

  it("serve 仍在运行时拒绝 wipe", async () => {
    const { dataDir, dbPath, db } = await setup();
    db.close();
    writeServerLock(dataDir);

    await expect(wipeData(dbPath, dataDir)).rejects.toThrow(/wipe_refused_server_running/);
  });
});

describe("createConfirmationIssuer", () => {
  it("令牌绑定能力、单次使用且过期失效", async () => {
    const issuer = createConfirmationIssuer(50);
    const first = issuer.issue("preview.generate");
    expect(first.capabilityId).toBe("preview.generate");
    expect(issuer.consume(first.token, "other.capability")).toBe(false);
    expect(issuer.consume(first.token, "preview.generate")).toBe(false);

    const second = issuer.issue("preview.generate");
    expect(issuer.consume(second.token, "preview.generate")).toBe(true);
    expect(issuer.consume(second.token, "preview.generate")).toBe(false);

    const third = issuer.issue("preview.generate");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(issuer.consume(third.token, "preview.generate")).toBe(false);
  });
});
