import { randomUUID } from "node:crypto";
import { defineCapability, defineModule, ModuleManifest } from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import { type PriceSnapshotRow, rowToPriceSnapshot, valueScoreMigrations } from "./migrations";
import {
  ListPriceSnapshotsInput,
  ListPriceSnapshotsOutput,
  PriceSnapshot,
  RecordPriceSnapshotInput,
  ValueScoreInput,
  ValueScoreOutput,
} from "./schema";
import { evaluateValueScore, summarizeSnapshots } from "./scoring";

export { valueScoreMigrations } from "./migrations";
export * from "./schema";
export {
  computePercentile,
  deriveBrandSatisfaction,
  evaluateValueScore,
  SCORE_WEIGHTS,
  summarizeSnapshots,
} from "./scoring";

const manifest = ModuleManifest.parse(rawManifest);

export default defineModule({
  manifest,
  migrations: valueScoreMigrations,
  register(registrar) {
    const repository = registrar.repository;

    registrar.capability(
      defineCapability({
        id: "value.snapshot.record",
        risk: "write",
        input: RecordPriceSnapshotInput,
        output: PriceSnapshot,
        handler: async (input, ctx) => {
          const id = randomUUID();
          const recordedAt = input.recordedAt ?? ctx.now().toISOString();

          await repository.run(
            `INSERT INTO value_price_snapshots
              (id, item_key, title, brand, category, price_amount, currency, source, recorded_at, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              input.itemKey,
              input.title ?? null,
              input.brand ?? null,
              input.category,
              input.priceAmount,
              input.currency,
              input.source,
              recordedAt,
              input.notes ?? null,
            ],
          );

          const snapshot: PriceSnapshot = {
            id,
            itemKey: input.itemKey,
            title: input.title,
            brand: input.brand,
            category: input.category,
            priceAmount: input.priceAmount,
            currency: input.currency,
            source: input.source,
            recordedAt,
            notes: input.notes,
          };
          ctx.emit("PriceSnapshotRecorded", snapshot);
          return snapshot;
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "value.snapshot.list",
        risk: "read",
        input: ListPriceSnapshotsInput,
        output: ListPriceSnapshotsOutput,
        handler: async (input) => {
          const clauses: string[] = [];
          const params: unknown[] = [];

          if (input?.itemKey) {
            clauses.push("item_key = ?");
            params.push(input.itemKey);
          }
          if (input?.brand) {
            clauses.push("brand = ?");
            params.push(input.brand);
          }
          if (input?.category) {
            clauses.push("category = ?");
            params.push(input.category);
          }
          if (input?.currency) {
            clauses.push("currency = ?");
            params.push(input.currency);
          }

          const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
          const limit = input?.limit ?? 500;
          params.push(limit);

          const rows = await repository.all<PriceSnapshotRow>(
            `SELECT * FROM value_price_snapshots ${where} ORDER BY recorded_at DESC, id DESC LIMIT ?`,
            params,
          );
          const snapshots = rows.map(rowToPriceSnapshot);
          const summary = summarizeSnapshots(snapshots, {
            currency: input?.currency,
            currentPrice: input?.currentPrice,
          });

          return {
            snapshots,
            minPrice: summary.primary?.minPrice,
            maxPrice: summary.primary?.maxPrice,
            avgPrice: summary.primary?.avgPrice,
            latestPrice: summary.primary?.latestPrice,
            currency: summary.primary?.currency,
            currentPercentile: summary.primary?.currentPercentile,
            mixedCurrencies: summary.mixedCurrencies,
            byCurrency: summary.byCurrency,
          };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "value.score",
        risk: "read",
        input: ValueScoreInput,
        output: ValueScoreOutput,
        handler: async (input) => {
          let sameCurrencySnapshots: PriceSnapshot[] = [];
          if (input.itemKey) {
            const rows = await repository.all<PriceSnapshotRow>(
              `SELECT * FROM value_price_snapshots
               WHERE item_key = ? AND currency = ?
               ORDER BY recorded_at DESC, id DESC`,
              [input.itemKey, input.currency],
            );
            sameCurrencySnapshots = rows.map(rowToPriceSnapshot);
          }
          return evaluateValueScore(input, sameCurrencySnapshots);
        },
      }),
    );
  },
});
