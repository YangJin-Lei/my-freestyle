import { randomUUID } from "node:crypto";
import { defineCapability, defineModule, ModuleManifest } from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import {
  rowToWardrobeItem,
  rowToWardrobeOutfit,
  type WardrobeItemRow,
  type WardrobeOutfitRow,
  wardrobeMigrations,
} from "./migrations";
import {
  WardrobeDeleteInput,
  WardrobeDeleteOutput,
  WardrobeItem,
  WardrobeItemsListInput,
  WardrobeItemsListOutput,
  WardrobeItemUpsertInput,
  WardrobeOutfit,
  WardrobeOutfitsListInput,
  WardrobeOutfitsListOutput,
  WardrobeOutfitUpsertInput,
} from "./schema";

export { wardrobeMigrations } from "./migrations";
export * from "./schema";

const manifest = ModuleManifest.parse(rawManifest);

function escapeLike(raw: string): string {
  return `%${raw.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
}

function dedupeStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export default defineModule({
  manifest,
  migrations: wardrobeMigrations,
  register(registrar) {
    const repository = registrar.repository;

    registrar.capability(
      defineCapability({
        id: "wardrobe.items.list",
        risk: "read",
        input: WardrobeItemsListInput,
        output: WardrobeItemsListOutput,
        handler: async (input) => {
          const clauses: string[] = [];
          const params: unknown[] = [];
          if (input?.category) {
            clauses.push("category = ?");
            params.push(input.category);
          }
          const keyword = input?.query?.trim();
          if (keyword) {
            const pattern = escapeLike(keyword);
            clauses.push(
              "(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(brand, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(notes, '')) LIKE ? ESCAPE '\\' OR LOWER(tags_json) LIKE ? ESCAPE '\\')",
            );
            params.push(pattern, pattern, pattern, pattern);
          }
          const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
          const limit = input?.limit ?? 500;
          params.push(limit);

          const rows = await repository.all<WardrobeItemRow>(
            `SELECT * FROM wardrobe_items ${where} ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT ?`,
            params,
          );
          return { items: rows.map(rowToWardrobeItem) };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "wardrobe.items.upsert",
        risk: "write",
        input: WardrobeItemUpsertInput,
        output: WardrobeItem,
        handler: async (input, ctx) => {
          const id = input.id ?? randomUUID();
          const now = ctx.now().toISOString();
          const tags = dedupeStrings(input.tags);

          const item = await repository.transaction(async (tx) => {
            const existing = await tx.get<{ created_at: string }>(
              "SELECT created_at FROM wardrobe_items WHERE id = ?",
              [id],
            );
            const createdAt = existing?.created_at ?? now;
            await tx.run(
              `INSERT INTO wardrobe_items
                (id, category, title, brand, source_url, asset_id, measurements_json,
                 proportion_json, tags_json, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 category = excluded.category,
                 title = excluded.title,
                 brand = excluded.brand,
                 source_url = excluded.source_url,
                 asset_id = excluded.asset_id,
                 measurements_json = excluded.measurements_json,
                 proportion_json = excluded.proportion_json,
                 tags_json = excluded.tags_json,
                 notes = excluded.notes,
                 updated_at = excluded.updated_at`,
              [
                id,
                input.category,
                input.title,
                input.brand ?? null,
                input.sourceUrl ?? null,
                input.assetId ?? null,
                JSON.stringify(input.measurements),
                input.proportion ? JSON.stringify(input.proportion) : null,
                JSON.stringify(tags),
                input.notes ?? null,
                createdAt,
                now,
              ],
            );
            const row = await tx.get<WardrobeItemRow>("SELECT * FROM wardrobe_items WHERE id = ?", [
              id,
            ]);
            if (!row) {
              throw new Error(`wardrobe_item_upsert_failed:${id}`);
            }
            return rowToWardrobeItem(row);
          });

          ctx.emit("WardrobeItemUpserted", item);
          return item;
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "wardrobe.items.delete",
        risk: "write",
        input: WardrobeDeleteInput,
        output: WardrobeDeleteOutput,
        handler: async (input, ctx) => {
          const deleted = await repository.transaction(async (tx) => {
            const existing = await tx.get<{ id: string }>(
              "SELECT id FROM wardrobe_items WHERE id = ?",
              [input.id],
            );
            if (!existing) {
              return false;
            }
            await tx.run("DELETE FROM wardrobe_items WHERE id = ?", [input.id]);
            return true;
          });
          if (deleted) {
            ctx.emit("WardrobeItemDeleted", { id: input.id });
          }
          return { id: input.id, deleted };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "wardrobe.outfits.list",
        risk: "read",
        input: WardrobeOutfitsListInput,
        output: WardrobeOutfitsListOutput,
        handler: async (input) => {
          const clauses: string[] = [];
          const params: unknown[] = [];
          if (input?.scene) {
            clauses.push("scene = ?");
            params.push(input.scene);
          }
          const keyword = input?.query?.trim();
          if (keyword) {
            const pattern = escapeLike(keyword);
            clauses.push(
              "(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(notes, '')) LIKE ? ESCAPE '\\')",
            );
            params.push(pattern, pattern);
          }
          const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
          const limit = input?.limit ?? 500;
          params.push(limit);

          const rows = await repository.all<WardrobeOutfitRow>(
            `SELECT * FROM wardrobe_outfits ${where} ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT ?`,
            params,
          );
          return { outfits: rows.map(rowToWardrobeOutfit) };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "wardrobe.outfits.upsert",
        risk: "write",
        input: WardrobeOutfitUpsertInput,
        output: WardrobeOutfit,
        handler: async (input, ctx) => {
          const id = input.id ?? randomUUID();
          const now = ctx.now().toISOString();
          const itemIds = dedupeStrings(input.itemIds ?? input.layers.map((layer) => layer.itemId));

          const outfit = await repository.transaction(async (tx) => {
            const existing = await tx.get<{ created_at: string }>(
              "SELECT created_at FROM wardrobe_outfits WHERE id = ?",
              [id],
            );
            const createdAt = existing?.created_at ?? now;
            await tx.run(
              `INSERT INTO wardrobe_outfits
                (id, name, scene, person_asset_id, calibration_json, layers_json,
                 composite_asset_id, preview_asset_id, item_ids_json, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 scene = excluded.scene,
                 person_asset_id = excluded.person_asset_id,
                 calibration_json = excluded.calibration_json,
                 layers_json = excluded.layers_json,
                 composite_asset_id = excluded.composite_asset_id,
                 preview_asset_id = excluded.preview_asset_id,
                 item_ids_json = excluded.item_ids_json,
                 notes = excluded.notes,
                 updated_at = excluded.updated_at`,
              [
                id,
                input.name,
                input.scene,
                input.personAssetId ?? null,
                input.calibration ? JSON.stringify(input.calibration) : null,
                JSON.stringify(input.layers),
                input.compositeAssetId ?? null,
                input.previewAssetId ?? null,
                JSON.stringify(itemIds),
                input.notes ?? null,
                createdAt,
                now,
              ],
            );
            const row = await tx.get<WardrobeOutfitRow>(
              "SELECT * FROM wardrobe_outfits WHERE id = ?",
              [id],
            );
            if (!row) {
              throw new Error(`wardrobe_outfit_upsert_failed:${id}`);
            }
            return rowToWardrobeOutfit(row);
          });

          ctx.emit("WardrobeOutfitUpserted", outfit);
          return outfit;
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "wardrobe.outfits.delete",
        risk: "write",
        input: WardrobeDeleteInput,
        output: WardrobeDeleteOutput,
        handler: async (input, ctx) => {
          const deleted = await repository.transaction(async (tx) => {
            const existing = await tx.get<{ id: string }>(
              "SELECT id FROM wardrobe_outfits WHERE id = ?",
              [input.id],
            );
            if (!existing) {
              return false;
            }
            await tx.run("DELETE FROM wardrobe_outfits WHERE id = ?", [input.id]);
            return true;
          });
          if (deleted) {
            ctx.emit("WardrobeOutfitDeleted", { id: input.id });
          }
          return { id: input.id, deleted };
        },
      }),
    );
  },
});
