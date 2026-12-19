import { createHash } from "node:crypto";
import type {
  AssetStore,
  ImageExecutionOptions,
  MotionDuration,
  MotionMode,
  MotionPresetId,
  PosePresetId,
  Repository,
  SqlMigration,
  VisualGuideMode,
} from "@freestyle/sdk";
import type { ResolvedReference } from "./prompts";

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
  {
    version: 2,
    up: [
      `CREATE TABLE IF NOT EXISTS preview_preference_feedback (
        feedback_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        category TEXT,
        created_at TEXT NOT NULL,
        feedback_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS preview_preference_feedback_created_at
        ON preview_preference_feedback (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS preview_preference_feedback_category
        ON preview_preference_feedback (category, created_at DESC)`,
    ],
  },
  {
    version: 3,
    up: [
      `CREATE TABLE IF NOT EXISTS preview_custom_scenes (
        scene_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        prompt_text TEXT NOT NULL,
        tags_json TEXT,
        created_at TEXT,
        updated_at TEXT
      )`,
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

export const CACHE_SCHEMA_VERSION = 2;

interface PreviewCacheIdentity {
  readonly providerId: string;
  readonly model: string;
  readonly providerConfiguration?: string;
  readonly promptSha256: string;
  readonly preferenceHintSha256?: string;
}

export interface NormalizedPreviewCacheSpec extends PreviewCacheIdentity {
  readonly visualGuideMode?: Exclude<VisualGuideMode, "off">;
  readonly variantIndex?: number;
  readonly references: readonly {
    readonly role: ResolvedReference["role"] | "pose_anchor" | "pose_identity";
    readonly mime: string;
    readonly contentSha256: string;
  }[];
  readonly execution: ImageExecutionOptions;
  readonly sourceWidth?: number;
  readonly sourceHeight?: number;
}

export interface PosePreviewCacheSpec extends NormalizedPreviewCacheSpec {
  readonly kind: "pose_derive";
  readonly posePreset: PosePresetId;
  readonly framing: "full" | "mid";
  readonly preserveBackground: boolean;
  readonly customPoseNoteSha256?: string;
  readonly garmentSummarySha256?: string;
  readonly requestedQuality?: string;
  readonly scenePresetId?: string;
  readonly sceneContentSha256?: string;
}

export interface MotionPreviewCacheSpec extends PreviewCacheIdentity {
  readonly kind: "motion_i2v";
  readonly mode: MotionMode;
  readonly motionPreset: MotionPresetId;
  readonly durationSec: MotionDuration;
  readonly references: readonly {
    readonly role: "motion_start" | "motion_end";
    readonly mime: string;
    readonly contentSha256: string;
  }[];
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

export function buildPreviewCacheKey(
  spec: NormalizedPreviewCacheSpec | PosePreviewCacheSpec | MotionPreviewCacheSpec,
): {
  readonly cacheKey: string;
  readonly specJson: string;
} {
  const specJson = canonicalStringify({ version: CACHE_SCHEMA_VERSION, ...spec });
  const cacheKey = createHash("sha256").update(specJson).digest("hex");
  return { cacheKey, specJson };
}

export function buildCandidateCacheKey(
  spec: NormalizedPreviewCacheSpec | PosePreviewCacheSpec,
  variantIndex: number,
) {
  return {
    ...buildPreviewCacheKey({ ...spec, variantIndex }),
    legacyCacheKey: variantIndex === 0 ? buildPreviewCacheKey(spec).cacheKey : undefined,
  };
}

export async function lookupValidCache(
  repository: Repository,
  assets: AssetStore,
  cacheKey: string,
  nowIso: string,
  legacyCacheKey?: string,
): Promise<PreviewCacheRow | undefined> {
  const row = await repository.get<PreviewCacheRow>(
    "SELECT * FROM preview_cache WHERE cache_key = ?",
    [cacheKey],
  );
  if (!row) {
    return legacyCacheKey
      ? lookupValidCache(repository, assets, legacyCacheKey, nowIso)
      : undefined;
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
  legacyCacheKey?: string,
): Promise<{
  readonly hit: boolean;
  readonly assetId?: string;
  readonly asset?: Awaited<ReturnType<AssetStore["put"]>>;
}> {
  const row = await repository.get<Pick<PreviewCacheRow, "cache_key" | "asset_id">>(
    "SELECT cache_key, asset_id FROM preview_cache WHERE cache_key = ?",
    [cacheKey],
  );
  if (!row) {
    return legacyCacheKey ? peekCacheHit(repository, assets, legacyCacheKey) : { hit: false };
  }
  const existingAsset = await assets.get(row.asset_id);
  if (!existingAsset) {
    return { hit: false };
  }
  return { hit: true, assetId: row.asset_id, asset: existingAsset.info };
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
