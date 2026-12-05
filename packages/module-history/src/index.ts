import { randomUUID } from "node:crypto";
import {
  defineCapability,
  defineModule,
  FitFeedbackRecord,
  HistoryView,
  ModuleManifest,
  Money,
  PurchaseRecord,
  type SqlMigration,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";

const manifest = ModuleManifest.parse(rawManifest);

const PurchaseSource = z.enum(["manual", "csv", "commerce"]);

const PurchaseInput = z.object({
  offerId: z.string().min(1).optional(),
  category: z.string().min(1),
  title: z.string().optional(),
  brand: z.string().optional(),
  purchasedAt: z.string().min(1).optional(),
  price: Money.optional(),
  sizeLabel: z.string().optional(),
  sizeAssetId: z.string().optional(),
  source: PurchaseSource.default("manual"),
});

const FeedbackInput = z.object({
  purchaseId: z.string().min(1),
  feedback: z.string().min(1),
  comment: z.string().optional(),
  brand: z.string().optional(),
  shop: z.string().optional(),
  recordedAt: z.string().min(1).optional(),
});

interface PurchaseRow {
  readonly id: string;
  readonly offer_id: string;
  readonly category: string;
  readonly title: string | null;
  readonly brand: string | null;
  readonly purchased_at: string;
  readonly price_json: string | null;
  readonly size_label: string | null;
  readonly size_asset_id: string | null;
  readonly source: string;
}

interface FeedbackRow {
  readonly id: string;
  readonly purchase_id: string;
  readonly category: string;
  readonly offer_id: string;
  readonly brand: string | null;
  readonly shop: string | null;
  readonly feedback: string;
  readonly comment: string | null;
  readonly recorded_at: string;
}

const migrations: readonly SqlMigration[] = [
  {
    version: 1,
    up: [
      `CREATE TABLE IF NOT EXISTS history_purchases (
        id TEXT PRIMARY KEY,
        offer_id TEXT NOT NULL,
        category TEXT NOT NULL,
        purchased_at TEXT NOT NULL,
        price_json TEXT,
        size_label TEXT,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS history_purchases_category
        ON history_purchases (category, purchased_at)`,
      `CREATE TABLE IF NOT EXISTS history_feedback (
        id TEXT PRIMARY KEY,
        purchase_id TEXT NOT NULL REFERENCES history_purchases(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        offer_id TEXT NOT NULL,
        brand TEXT,
        shop TEXT,
        feedback TEXT NOT NULL,
        comment TEXT,
        recorded_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS history_feedback_category
        ON history_feedback (category, recorded_at)`,
    ],
  },
  {
    version: 2,
    up: [
      `ALTER TABLE history_purchases ADD COLUMN title TEXT`,
      `ALTER TABLE history_purchases ADD COLUMN brand TEXT`,
      `ALTER TABLE history_purchases ADD COLUMN size_asset_id TEXT`,
    ],
  },
];

function toPurchase(row: PurchaseRow): PurchaseRecord {
  return {
    id: row.id,
    offerId: row.offer_id,
    category: row.category,
    title: row.title ?? undefined,
    brand: row.brand ?? undefined,
    purchasedAt: row.purchased_at,
    price: row.price_json ? Money.parse(JSON.parse(row.price_json)) : undefined,
    sizeLabel: row.size_label ?? undefined,
    sizeAssetId: row.size_asset_id ?? undefined,
    source: PurchaseSource.parse(row.source),
  };
}

function toFeedback(row: FeedbackRow): FitFeedbackRecord {
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    category: row.category,
    offerId: row.offer_id,
    brand: row.brand ?? undefined,
    shop: row.shop ?? undefined,
    feedback: row.feedback,
    comment: row.comment ?? undefined,
    recordedAt: row.recorded_at,
  };
}

export default defineModule({
  manifest,
  migrations,
  register(registrar) {
    const repository = registrar.repository;

    registrar.capability(
      defineCapability({
        id: "history.list",
        risk: "read",
        input: z.object({ category: z.string().min(1).optional() }).optional(),
        output: HistoryView,
        handler: async (input) => {
          const category = input?.category;
          const purchases = await repository.all<PurchaseRow>(
            category
              ? "SELECT * FROM history_purchases WHERE category = ? ORDER BY purchased_at DESC"
              : "SELECT * FROM history_purchases ORDER BY purchased_at DESC",
            category ? [category] : [],
          );
          const feedback = await repository.all<FeedbackRow>(
            category
              ? "SELECT * FROM history_feedback WHERE category = ? ORDER BY recorded_at DESC"
              : "SELECT * FROM history_feedback ORDER BY recorded_at DESC",
            category ? [category] : [],
          );
          return {
            purchases: purchases.map(toPurchase),
            feedback: feedback.map(toFeedback),
          };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "history.record_purchase",
        risk: "write",
        input: PurchaseInput,
        output: PurchaseRecord,
        handler: async (input, ctx) => {
          const id = randomUUID();
          const offerId = input.offerId ?? `manual-${id}`;
          const purchasedAt = input.purchasedAt ?? ctx.now().toISOString();
          await repository.run(
            `INSERT INTO history_purchases
              (id, offer_id, category, title, brand, purchased_at, price_json, size_label,
               size_asset_id, source, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              offerId,
              input.category,
              input.title ?? null,
              input.brand ?? null,
              purchasedAt,
              input.price ? JSON.stringify(input.price) : null,
              input.sizeLabel ?? null,
              input.sizeAssetId ?? null,
              input.source,
              ctx.now().toISOString(),
            ],
          );
          const record: PurchaseRecord = {
            id,
            offerId,
            category: input.category,
            title: input.title,
            brand: input.brand,
            purchasedAt,
            price: input.price,
            sizeLabel: input.sizeLabel,
            sizeAssetId: input.sizeAssetId,
            source: input.source,
          };
          ctx.emit("PurchaseRecorded", record);
          return record;
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "history.record_feedback",
        risk: "write",
        input: FeedbackInput,
        output: FitFeedbackRecord,
        handler: async (input, ctx) => {
          const purchase = await repository.get<PurchaseRow>(
            "SELECT * FROM history_purchases WHERE id = ?",
            [input.purchaseId],
          );
          if (!purchase) {
            throw new Error(`history_purchase_not_found:${input.purchaseId}`);
          }
          const id = randomUUID();
          const recordedAt = input.recordedAt ?? ctx.now().toISOString();
          await repository.run(
            `INSERT INTO history_feedback
              (id, purchase_id, category, offer_id, brand, shop, feedback, comment, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              input.purchaseId,
              purchase.category,
              purchase.offer_id,
              input.brand ?? null,
              input.shop ?? null,
              input.feedback,
              input.comment ?? null,
              recordedAt,
            ],
          );
          const record: FitFeedbackRecord = {
            id,
            purchaseId: input.purchaseId,
            category: purchase.category,
            offerId: purchase.offer_id,
            brand: input.brand,
            shop: input.shop,
            feedback: input.feedback,
            comment: input.comment,
            recordedAt,
          };
          ctx.emit("FitFeedbackSubmitted", record);
          return record;
        },
      }),
    );
  },
});
