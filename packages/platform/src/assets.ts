import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AssetInfo, AssetStore, StoredAsset } from "@freestyle/core";
import type { SqliteDatabase } from "./db";
import { withDbLock } from "./db-lock";

const MAX_ASSET_BYTES = 25 * 1024 * 1024;

interface AssetRow {
  readonly id: string;
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly created_at: string;
}

function toInfo(row: AssetRow): AssetInfo {
  return {
    id: row.id,
    mime: row.mime,
    bytes: row.bytes,
    sha256: row.sha256,
    createdAt: row.created_at,
    url: `/api/assets/${row.id}`,
  };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export function createAssetStore(db: SqliteDatabase, dataDir: string): AssetStore {
  const assetsDir = join(dataDir, "assets");

  return {
    async put(bytes, mime): Promise<AssetInfo> {
      if (!mime.startsWith("image/")) {
        throw new Error(`asset_mime_invalid:${mime}`);
      }
      if (bytes.byteLength === 0) {
        throw new Error("asset_empty");
      }
      if (bytes.byteLength > MAX_ASSET_BYTES) {
        throw new Error("asset_too_large");
      }

      const sha256 = createHash("sha256").update(bytes).digest("hex");

      return withDbLock(db, async () => {
        const rows = db
          .prepare(
            "SELECT id, mime, bytes, sha256, created_at FROM assets WHERE sha256 = ? ORDER BY created_at ASC, id ASC",
          )
          .all(sha256) as AssetRow[];

        for (const row of rows) {
          if (await fileExists(join(assetsDir, row.id))) {
            return toInfo(row);
          }
        }

        await mkdir(assetsDir, { recursive: true });

        // 文件丢失时复用最早的孤儿行，避免同 sha256 无限堆积。
        const orphan = rows[0];
        if (orphan) {
          await writeFile(join(assetsDir, orphan.id), bytes);
          db.prepare("UPDATE assets SET mime = ?, bytes = ? WHERE id = ?").run(
            mime,
            bytes.byteLength,
            orphan.id,
          );
          for (const extra of rows.slice(1)) {
            db.prepare("DELETE FROM assets WHERE id = ?").run(extra.id);
          }
          return toInfo({
            ...orphan,
            mime,
            bytes: bytes.byteLength,
          });
        }

        const id = randomUUID();
        const createdAt = new Date().toISOString();
        await writeFile(join(assetsDir, id), bytes);
        db.prepare(
          "INSERT INTO assets (id, mime, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(id, mime, bytes.byteLength, sha256, createdAt);

        return {
          id,
          mime,
          bytes: bytes.byteLength,
          sha256,
          createdAt,
          url: `/api/assets/${id}`,
        };
      });
    },

    async get(id): Promise<StoredAsset | undefined> {
      const row = await withDbLock(
        db,
        () =>
          db
            .prepare("SELECT id, mime, bytes, sha256, created_at FROM assets WHERE id = ?")
            .get(id) as AssetRow | undefined,
      );
      if (!row) {
        return undefined;
      }
      let data: Buffer;
      try {
        data = await readFile(join(assetsDir, row.id));
      } catch {
        return undefined;
      }
      return { info: toInfo(row), bytes: new Uint8Array(data) };
    },
  };
}
