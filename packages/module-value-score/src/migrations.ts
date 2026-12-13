import type { SqlMigration } from "@freestyle/sdk";
import type { PriceSnapshot } from "./schema";

export const valueScoreMigrations: readonly SqlMigration[] = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS value_price_snapshots (
        id TEXT PRIMARY KEY,
        item_key TEXT NOT NULL,
        title TEXT,
        brand TEXT,
        category TEXT NOT NULL,
        price_amount REAL NOT NULL,
        currency TEXT NOT NULL,
        source TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        notes TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS value_price_snapshots_item_recorded
        ON value_price_snapshots (item_key, recorded_at)`,
      `CREATE INDEX IF NOT EXISTS value_price_snapshots_brand_category
        ON value_price_snapshots (brand, category, recorded_at)`,
    ],
  },
];

export interface PriceSnapshotRow {
  readonly id: string;
  readonly item_key: string;
  readonly title: string | null;
  readonly brand: string | null;
  readonly category: string;
  readonly price_amount: number;
  readonly currency: string;
  readonly source: string;
  readonly recorded_at: string;
  readonly notes: string | null;
}

export function rowToPriceSnapshot(row: PriceSnapshotRow): PriceSnapshot {
  return {
    id: row.id,
    itemKey: row.item_key,
    title: row.title ?? undefined,
    brand: row.brand ?? undefined,
    category: row.category,
    priceAmount: row.price_amount,
    currency: row.currency,
    source: row.source,
    recordedAt: row.recorded_at,
    notes: row.notes ?? undefined,
  };
}
