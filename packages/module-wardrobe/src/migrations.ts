import type { SqlMigration } from "@freestyle/sdk";
import {
  WardrobeCalibration,
  type WardrobeItem,
  WardrobeLayer,
  WardrobeMeasurements,
  type WardrobeOutfit,
  WardrobeProportion,
  WardrobeScene,
} from "./schema";

export const wardrobeMigrations: readonly SqlMigration[] = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS wardrobe_items (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        brand TEXT,
        source_url TEXT,
        asset_id TEXT,
        measurements_json TEXT NOT NULL,
        proportion_json TEXT,
        tags_json TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS wardrobe_items_category_updated
        ON wardrobe_items (category, updated_at)`,
      `CREATE INDEX IF NOT EXISTS wardrobe_items_updated
        ON wardrobe_items (updated_at)`,
      `CREATE TABLE IF NOT EXISTS wardrobe_outfits (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        scene TEXT NOT NULL,
        person_asset_id TEXT,
        calibration_json TEXT,
        layers_json TEXT NOT NULL,
        composite_asset_id TEXT,
        preview_asset_id TEXT,
        item_ids_json TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS wardrobe_outfits_scene_updated
        ON wardrobe_outfits (scene, updated_at)`,
      `CREATE INDEX IF NOT EXISTS wardrobe_outfits_updated
        ON wardrobe_outfits (updated_at)`,
    ],
  },
];

export interface WardrobeItemRow {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly brand: string | null;
  readonly source_url: string | null;
  readonly asset_id: string | null;
  readonly measurements_json: string;
  readonly proportion_json: string | null;
  readonly tags_json: string;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface WardrobeOutfitRow {
  readonly id: string;
  readonly name: string;
  readonly scene: string;
  readonly person_asset_id: string | null;
  readonly calibration_json: string | null;
  readonly layers_json: string;
  readonly composite_asset_id: string | null;
  readonly preview_asset_id: string | null;
  readonly item_ids_json: string;
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export function rowToWardrobeItem(row: WardrobeItemRow): WardrobeItem {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    brand: row.brand ?? undefined,
    sourceUrl: row.source_url ?? undefined,
    assetId: row.asset_id ?? undefined,
    measurements: WardrobeMeasurements.parse(JSON.parse(row.measurements_json)),
    proportion: row.proportion_json
      ? WardrobeProportion.parse(JSON.parse(row.proportion_json))
      : undefined,
    tags: JSON.parse(row.tags_json) as string[],
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function rowToWardrobeOutfit(row: WardrobeOutfitRow): WardrobeOutfit {
  return {
    id: row.id,
    name: row.name,
    scene: WardrobeScene.parse(row.scene),
    personAssetId: row.person_asset_id ?? undefined,
    calibration: row.calibration_json
      ? WardrobeCalibration.parse(JSON.parse(row.calibration_json))
      : undefined,
    layers: WardrobeLayer.array().parse(JSON.parse(row.layers_json)),
    compositeAssetId: row.composite_asset_id ?? undefined,
    previewAssetId: row.preview_asset_id ?? undefined,
    itemIds: JSON.parse(row.item_ids_json) as string[],
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
