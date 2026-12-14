import { createHash } from "node:crypto";
import type { CameraMetadataInput } from "@freestyle/fit-kit";
import type { AssetStore, ProfileView, Repository, SqlMigration } from "@freestyle/sdk";
import type { PreviewProportionSpec, PreviewScene, SizeChartInputRow } from "./prompts";

export const previewMigrations: readonly SqlMigration[] = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS preview_cache (
        cache_key TEXT PRIMARY KEY,
        spec_json TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        url TEXT NOT NULL,
        mime TEXT NOT NULL,
        label TEXT,
        prompt TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_hit_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS preview_cache_asset_id ON preview_cache (asset_id)`,
    ],
  },
];

export interface PreviewCacheRow {
  readonly cache_key: string;
  readonly spec_json: string;
  readonly provider: string;
  readonly model: string;
  readonly asset_id: string;
  readonly url: string;
  readonly mime: string;
  readonly label: string | null;
  readonly prompt: string;
  readonly created_at: string;
  readonly last_hit_at: string;
}

export interface NormalizedOutfitCacheItem {
  readonly slot: string;
  readonly title?: string;
  readonly assetId?: string;
  readonly assetSha256?: string;
  readonly measurements?: {
    readonly lengthCm?: number;
    readonly shoulderWidthCm?: number;
    readonly chestCm?: number;
  };
  readonly placement?: {
    readonly x: number;
    readonly y: number;
    readonly widthRatio?: number;
    readonly heightRatio?: number;
  };
}

export interface NormalizedPreviewCacheSpec {
  readonly scene: PreviewScene;
  readonly provider: string;
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly subjectSha256: string;
  readonly sizeTagSha256?: string;
  readonly compositeSha256?: string;
  readonly referenceSha256s: readonly string[];
  readonly hasCompositeBase: boolean;
  readonly title?: string;
  readonly brand?: string;
  readonly sizeLabel?: string;
  readonly sizeChart: readonly SizeChartInputRow[];
  readonly itemNames: readonly string[];
  readonly itemCategories: readonly string[];
  readonly outfitItems?: readonly NormalizedOutfitCacheItem[];
  readonly notes?: string;
  readonly proportion?: PreviewProportionSpec;
  readonly camera?: CameraMetadataInput;
  readonly profile: ProfileView;
}

export function computeBytesSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === "number") {
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = canonicalize(item);
      return normalized === undefined ? null : normalized;
    });
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const normalized = canonicalize(record[key]);
    if (normalized !== undefined) {
      sorted[key] = normalized;
    }
  }
  return sorted;
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function buildPreviewCacheKey(spec: NormalizedPreviewCacheSpec): {
  readonly cacheKey: string;
  readonly specJson: string;
} {
  const specJson = canonicalStringify(spec);
  const cacheKey = createHash("sha256").update(specJson).digest("hex");
  return { cacheKey, specJson };
}

export async function lookupValidCache(
  repository: Repository,
  assets: AssetStore,
  cacheKey: string,
  nowIso: string,
): Promise<PreviewCacheRow | undefined> {
  const row = await repository.get<PreviewCacheRow>(
    "SELECT * FROM preview_cache WHERE cache_key = ?",
    [cacheKey],
  );
  if (!row) {
    return undefined;
  }
  const existingAsset = await assets.get(row.asset_id);
  if (!existingAsset) {
    await repository.run("DELETE FROM preview_cache WHERE cache_key = ?", [cacheKey]);
    return undefined;
  }
  await repository.run("UPDATE preview_cache SET last_hit_at = ? WHERE cache_key = ?", [
    nowIso,
    cacheKey,
  ]);
  return { ...row, last_hit_at: nowIso };
}

export async function peekCacheHit(
  repository: Repository,
  assets: AssetStore,
  cacheKey: string,
): Promise<{ readonly hit: boolean; readonly assetId?: string }> {
  const row = await repository.get<Pick<PreviewCacheRow, "cache_key" | "asset_id">>(
    "SELECT cache_key, asset_id FROM preview_cache WHERE cache_key = ?",
    [cacheKey],
  );
  if (!row) {
    return { hit: false };
  }
  const existingAsset = await assets.get(row.asset_id);
  if (!existingAsset) {
    return { hit: false };
  }
  return { hit: true, assetId: row.asset_id };
}

export async function saveCacheEntry(
  repository: Repository,
  entry: Omit<PreviewCacheRow, "label"> & { readonly label?: string },
): Promise<void> {
  await repository.run(
    `INSERT INTO preview_cache
      (cache_key, spec_json, provider, model, asset_id, url, mime, label, prompt, created_at, last_hit_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       spec_json = excluded.spec_json,
       provider = excluded.provider,
       model = excluded.model,
       asset_id = excluded.asset_id,
       url = excluded.url,
       mime = excluded.mime,
       label = excluded.label,
       prompt = excluded.prompt,
       last_hit_at = excluded.last_hit_at`,
    [
      entry.cache_key,
      entry.spec_json,
      entry.provider,
      entry.model,
      entry.asset_id,
      entry.url,
      entry.mime,
      entry.label ?? null,
      entry.prompt,
      entry.created_at,
      entry.last_hit_at,
    ],
  );
}
