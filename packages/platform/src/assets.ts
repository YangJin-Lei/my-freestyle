import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AssetInfo, AssetStore, StoredAsset } from "@freestyle/core";
import type { SqliteDatabase } from "./db";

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

export function createAssetStore(db: SqliteDatabase, dataDir: string): AssetStore {
  const assetsDir = join(dataDir, "assets");
  const insert = db.prepare(
    "INSERT INTO assets (id, mime, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const select = db.prepare("SELECT id, mime, bytes, sha256, created_at FROM assets WHERE id = ?");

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

      await mkdir(assetsDir, { recursive: true });
      const id = randomUUID();
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const createdAt = new Date().toISOString();
      await writeFile(join(assetsDir, id), bytes);
      insert.run(id, mime, bytes.byteLength, sha256, createdAt);

      return {
        id,
        mime,
        bytes: bytes.byteLength,
        sha256,
        createdAt,
        url: `/api/assets/${id}`,
      };
    },

    async get(id): Promise<StoredAsset | undefined> {
      const row = select.get(id) as AssetRow | undefined;
      if (!row) {
        return undefined;
      }
      const data = await readFile(join(assetsDir, row.id));
      return { info: toInfo(row), bytes: new Uint8Array(data) };
    },
  };
}
