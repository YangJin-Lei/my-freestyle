import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@freestyle/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAssetStore,
  openDatabase,
  platformMigrations,
  runMigrations,
  type SqliteDatabase,
} from "../src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const tempDirs: string[] = [];

async function createStore(): Promise<{
  db: SqliteDatabase;
  dataDir: string;
  store: ReturnType<typeof createAssetStore>;
}> {
  const dataDir = await mkdtemp(join(tmpdir(), "freestyle-assets-"));
  tempDirs.push(dataDir);
  const db = openDatabase(":memory:");
  runMigrations(db, [{ id: "platform", migrations: platformMigrations }], silentLogger);
  return { db, dataDir, store: createAssetStore(db, dataDir) };
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("createAssetStore", () => {
  it("写入并读回图片资源", async () => {
    const { db, store } = await createStore();
    const bytes = new TextEncoder().encode("fake-image-bytes");

    const info = await store.put(bytes, "image/png");

    expect(info.url).toBe(`/api/assets/${info.id}`);
    expect(info.bytes).toBe(bytes.byteLength);
    expect(info.sha256).toHaveLength(64);

    const stored = await store.get(info.id);
    expect(stored?.info).toEqual(info);
    expect(stored && new TextDecoder().decode(stored.bytes)).toBe("fake-image-bytes");
    db.close();
  });

  it("拒绝非图片或空内容", async () => {
    const { db, store } = await createStore();

    await expect(store.put(new Uint8Array([1]), "text/plain")).rejects.toThrow(
      /asset_mime_invalid:text\/plain/,
    );
    await expect(store.put(new Uint8Array(), "image/png")).rejects.toThrow(/asset_empty/);
    db.close();
  });

  it("相同内容去重返回已有资源", async () => {
    const { db, store } = await createStore();
    const bytes = new TextEncoder().encode("duplicate-image");

    const first = await store.put(bytes, "image/png");
    const second = await store.put(bytes, "image/png");

    expect(second.id).toBe(first.id);
    expect(second.sha256).toBe(first.sha256);
    db.close();
  });

  it("数据库记录存在但文件缺失时返回 undefined", async () => {
    const { db, dataDir, store } = await createStore();
    const info = await store.put(new TextEncoder().encode("lost-file"), "image/png");
    await rm(join(dataDir, "assets", info.id));

    expect(await store.get(info.id)).toBeUndefined();
    db.close();
  });

  it("文件缺失时 put 复用孤儿行而不是再插新行", async () => {
    const { db, dataDir, store } = await createStore();
    const bytes = new TextEncoder().encode("orphan-repair");
    const first = await store.put(bytes, "image/png");
    await rm(join(dataDir, "assets", first.id));

    const repaired = await store.put(bytes, "image/png");
    const again = await store.put(bytes, "image/png");

    expect(repaired.id).toBe(first.id);
    expect(again.id).toBe(first.id);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM assets WHERE sha256 = ?").get(first.sha256) as {
        n: number;
      },
    ).toEqual({ n: 1 });
    expect(await store.get(first.id)).toBeDefined();
    db.close();
  });

  it("文件残缺（体积不对）时 put 会原子重写", async () => {
    const { db, dataDir, store } = await createStore();
    const bytes = new TextEncoder().encode("full-content-bytes");
    const first = await store.put(bytes, "image/png");
    await writeFile(join(dataDir, "assets", first.id), "truncated");

    const repaired = await store.put(bytes, "image/png");
    const stored = await store.get(first.id);

    expect(repaired.id).toBe(first.id);
    expect(stored && new TextDecoder().decode(stored.bytes)).toBe("full-content-bytes");
    db.close();
  });

  it("未知资源返回 undefined", async () => {
    const { db, store } = await createStore();
    expect(await store.get("missing")).toBeUndefined();
    db.close();
  });
});
