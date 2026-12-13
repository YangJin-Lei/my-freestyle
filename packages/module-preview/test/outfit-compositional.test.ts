import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  AnyCapability,
  AssetInfo,
  AssetStore,
  Ctx,
  DataClass,
  ImageCap,
  ImageGenerator,
  ImageRequest,
  PackRegistry,
  PortRegistry,
  Repository,
  SqlMigration,
  StoredAsset,
} from "@freestyle/sdk";
import { describe, expect, it } from "vitest";
import preview from "../src/index";

class MemoryAssets implements AssetStore {
  private readonly items = new Map<string, StoredAsset>();

  seed(id: string, content: string, mime = "image/png"): AssetInfo {
    const bytes = new TextEncoder().encode(content);
    const info: AssetInfo = {
      id,
      mime,
      bytes: bytes.byteLength,
      sha256: `sha-${id}`,
      createdAt: new Date().toISOString(),
      url: `/api/assets/${id}`,
    };
    this.items.set(id, { info, bytes });
    return info;
  }

  async put(bytes: Uint8Array, mime: string): Promise<AssetInfo> {
    const id = `generated-${this.items.size + 1}`;
    const info: AssetInfo = {
      id,
      mime,
      bytes: bytes.byteLength,
      sha256: `sha-${id}`,
      createdAt: new Date().toISOString(),
      url: `/api/assets/${id}`,
    };
    this.items.set(id, { info, bytes });
    return info;
  }

  async get(id: string): Promise<StoredAsset | undefined> {
    return this.items.get(id);
  }
}

function createMemoryRepository(db: DatabaseSync): Repository {
  const repository: Repository = {
    async all<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      return db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
    },
    async get<T>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
      return db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
    },
    async run(sql: string, params: readonly unknown[] = []): Promise<void> {
      db.prepare(sql).run(...(params as SQLInputValue[]));
    },
    async transaction<T>(work: (tx: Repository) => Promise<T>): Promise<T> {
      db.exec("BEGIN");
      try {
        const result = await work(repository);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return repository;
}

function applyMigrations(db: DatabaseSync, migrations: readonly SqlMigration[]): void {
  for (const migration of migrations) {
    for (const statement of migration.up) {
      db.exec(statement);
    }
  }
}

function setupPreview() {
  const db = new DatabaseSync(":memory:");
  applyMigrations(db, preview.migrations ?? []);
  const assets = new MemoryAssets();
  const requests: ImageRequest[] = [];
  const generator: ImageGenerator = {
    id: "gemini",
    label: "Nano Banana",
    model: "gemini-2.5-flash-image",
    capabilities: new Set<ImageCap>(["text_to_image", "multi_reference"]),
    dataLeavesDevice: true,
    dataClasses: new Set<DataClass>(["photos", "product_images"]),
    generate: async (request) => {
      requests.push(request);
      return [
        { mime: "image/png", base64: Buffer.from(`gen-${requests.length}`).toString("base64") },
      ];
    },
    submit: async () => ({ id: "job-1", adapterId: "gemini" }),
    poll: async () => ({ status: "pending" }),
  };

  const capabilities = new Map<string, AnyCapability>();
  const ports = new Map<string, unknown>([
    ["AssetStore", assets],
    ["ImageGenerator", generator],
  ]);

  preview.register({
    repository: createMemoryRepository(db),
    packs: { get: () => undefined, list: () => [] } as PackRegistry,
    ports: { get: <T>(name: string) => ports.get(name) as T | undefined } as PortRegistry,
    capability: (cap) => capabilities.set(cap.id, cap),
    on: () => undefined,
    scorer: () => undefined,
    filter: () => undefined,
  });

  const ctx: Ctx = {
    call: async (id) => {
      if (id === "profile.get") {
        return { body: { heightCm: 175, weightKg: 68 } };
      }
      if (id === "history.list") {
        return { purchases: [], feedback: [] };
      }
      throw new Error(`unexpected_capability:${id}`);
    },
    emit: () => undefined,
    now: () => new Date("2026-12-13T12:00:00.000Z"),
  };

  async function call<T>(id: string, input: unknown): Promise<T> {
    const cap = capabilities.get(id);
    if (!cap) {
      throw new Error(`missing_cap:${id}`);
    }
    const parsed = cap.input.parse(input);
    const out = await cap.handler(parsed, ctx);
    return cap.output.parse(out) as T;
  }

  return { db, assets, requests, call };
}

describe("module-preview 组合式多图生图（outfit 场景）", () => {
  it("严格按 Image 1(人像) -> Image 2(合成底图) -> Image 3..N(单品原图去重) 编号、生成对应 Prompt 并纳入缓存哈希", async () => {
    const { db, assets, requests, call } = setupPreview();

    assets.seed("person-full", "person-bytes");
    assets.seed("composite-base", "composite-bytes");
    assets.seed("item-coat", "coat-bytes-v1");
    assets.seed("item-pants", "pants-bytes-v1");
    assets.seed("item-shoes", "shoes-bytes-v1");

    const basePayload = {
      scene: "outfit" as const,
      subjectAssetId: "person-full",
      compositeAssetId: "composite-base",
      referenceAssetIds: ["item-pants"], // 故意重复传入验证去重且保持 outfitItems 顺序
      outfitItems: [
        {
          slot: "outerwear",
          title: "卡其色风衣",
          assetId: "item-coat",
          measurements: { lengthCm: 108, shoulderWidthCm: 46, chestCm: 116 },
          placement: { x: 0.5, y: 0.36, widthRatio: 0.44, heightRatio: 0.48 },
        },
        {
          slot: "bottom",
          title: "深灰直筒西裤",
          assetId: "item-pants",
          measurements: { lengthCm: 102 },
          placement: { x: 0.5, y: 0.68, widthRatio: 0.32, heightRatio: 0.42 },
        },
        {
          slot: "shoes",
          title: "白色德训鞋",
          assetId: "item-shoes",
          placement: { x: 0.5, y: 0.91, widthRatio: 0.22, heightRatio: 0.1 },
        },
      ],
    };

    const first = await call<{
      status: string;
      assetId: string;
      prompt: string;
      cached?: boolean;
      cacheKey?: string;
    }>("preview.generate", basePayload);

    expect(first.status).toBe("succeeded");
    expect(first.cached).toBe(false);
    expect(first.cacheKey).toBeTruthy();
    expect(requests).toHaveLength(1);

    // 验证参考图严格顺序与去重：Image 1 人像, Image 2 合成底图, Image 3..5 单品
    expect(requests[0]?.references?.map((ref) => ref.id)).toEqual([
      "person-full",
      "composite-base",
      "item-coat",
      "item-pants",
      "item-shoes",
    ]);
    expect(requests[0]?.references?.[0]?.kind).toBe("user_photo");
    expect(requests[0]?.references?.[1]?.kind).toBe("reference");
    expect(requests[0]?.references?.slice(2).every((ref) => ref.kind === "product")).toBe(true);

    // 验证多图编号对应 Prompt
    const prompt = requests[0]?.prompt ?? "";
    expect(prompt).toContain("Image 1 (subject benchmark)");
    expect(prompt).toContain("Image 2 (proportional layout base)");
    expect(prompt).toContain("Image 3 -> 外套 (outerwear)「卡其色风衣」");
    expect(prompt).toContain("length 108 cm, shoulder 46 cm, chest 116 cm");
    expect(prompt).toContain("Image 4 -> 裤装/下装 (bottom)「深灰直筒西裤」");
    expect(prompt).toContain("Image 5 -> 鞋履 (shoes)「白色德训鞋」");
    expect(prompt).toContain("STRICT COMPOSITIONAL FIDELITY");

    // 相同输入命中缓存，不重复调用生图
    const second = await call<{ status: string; cached?: boolean; cacheKey?: string }>(
      "preview.generate",
      basePayload,
    );
    expect(second.status).toBe("succeeded");
    expect(second.cached).toBe(true);
    expect(second.cacheKey).toBe(first.cacheKey);
    expect(requests).toHaveLength(1);

    // 修改任一单品原图字节内容后，cacheKey 必须变更并重新生图
    assets.seed("item-coat", "coat-bytes-v2-changed");
    const afterAssetChange = await call<{ status: string; cached?: boolean; cacheKey?: string }>(
      "preview.generate",
      basePayload,
    );
    expect(afterAssetChange.cached).toBe(false);
    expect(afterAssetChange.cacheKey).not.toBe(first.cacheKey);
    expect(requests).toHaveLength(2);

    // 修改单品 placement/measurements 后，cacheKey 同样变更
    const afterPlacementChange = await call<{
      status: string;
      cached?: boolean;
      cacheKey?: string;
    }>("preview.generate", {
      ...basePayload,
      outfitItems: [
        {
          ...basePayload.outfitItems[0],
          placement: { x: 0.52, y: 0.36, widthRatio: 0.44, heightRatio: 0.48 },
        },
        basePayload.outfitItems[1],
        basePayload.outfitItems[2],
      ],
    });
    expect(afterPlacementChange.cached).toBe(false);
    expect(afterPlacementChange.cacheKey).not.toBe(afterAssetChange.cacheKey);
    expect(requests).toHaveLength(3);

    db.close();
  });
});
