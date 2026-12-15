import { describe, expect, it } from "vitest";
import type {
  AssetInfo,
  AssetStore,
  DataClass,
  ImageCap,
  ImageGenerator,
  ImageRequest,
  Logger,
  StoredAsset,
} from "../packages/core/src/index";
import history from "../packages/module-history/src/index";
import preview from "../packages/module-preview/src/index";
import profile from "../packages/module-profile/src/index";
import {
  createSqliteRepository,
  loadModules,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "../packages/platform/src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

class MemoryAssets implements AssetStore {
  private readonly items = new Map<string, StoredAsset>();

  seed(id: string, content: string, mime = "image/jpeg"): AssetInfo {
    const bytes = new TextEncoder().encode(content);
    const info: AssetInfo = {
      id,
      mime,
      bytes: bytes.byteLength,
      sha256: "test",
      createdAt: new Date().toISOString(),
      url: `/api/assets/${id}`,
    };
    this.items.set(id, { info, bytes });
    return info;
  }

  peek(id: string): StoredAsset | undefined {
    return this.items.get(id);
  }

  async put(bytes: Uint8Array, mime: string): Promise<AssetInfo> {
    const id = `asset-${this.items.size + 1}`;
    const info: AssetInfo = {
      id,
      mime,
      bytes: bytes.byteLength,
      sha256: "generated",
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

function createGenerator(prompts: string[]): ImageGenerator {
  return {
    id: "fake-provider",
    label: "Fake Provider",
    model: "fake-model",
    capabilities: new Set<ImageCap>(["text_to_image"]),
    dataLeavesDevice: true,
    dataClasses: new Set<DataClass>(["photos"]),
    generate: async (request: ImageRequest) => {
      prompts.push(request.prompt);
      return [{ mime: "image/png", base64: Buffer.from("generated-image").toString("base64") }];
    },
    submit: async () => ({ id: "job-1", adapterId: "fake-provider" }),
    poll: async () => ({ status: "pending" }),
  };
}

function setup(generator?: ImageGenerator) {
  const db = openDatabase(":memory:");
  const assets = new MemoryAssets();
  const loaded = loadModules({
    modules: [profile, history, preview],
    packs: [],
    availablePorts: ["Repository"],
    ports: {
      AssetStore: assets,
      ...(generator ? { ImageGenerator: generator } : {}),
    },
    createRepository: (_moduleId, tablePrefix) => createSqliteRepository(db, tablePrefix),
    logger: silentLogger,
  });
  runMigrations(
    db,
    [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
    silentLogger,
  );
  return { db, loaded, assets };
}

describe("preview 模块", () => {
  it("未配置生图服务时返回 unconfigured", async () => {
    const { db, loaded } = setup();
    const status = (await loaded.capabilities.call("preview.status", {}, loaded.ctx)) as {
      configured: boolean;
    };
    expect(status.configured).toBe(false);

    const result = (await loaded.capabilities.call(
      "preview.generate",
      { scene: "hair", subjectAssetId: "missing" },
      loaded.ctx,
    )) as { status: string };
    expect(result.status).toBe("unconfigured");
    db.close();
  });

  it("编排提示词、调用生图并保存结果资源", async () => {
    const prompts: string[] = [];
    const { db, loaded, assets } = setup(createGenerator(prompts));
    assets.seed("subject", "portrait");
    assets.seed("size-photo", "size-tag");

    await loaded.capabilities.call(
      "profile.update",
      { domain: "body", data: { heightCm: 175, weightKg: 70, chestCm: 104 } },
      loaded.ctx,
    );
    const purchase = (await loaded.capabilities.call(
      "history.record_purchase",
      {
        category: "apparel",
        title: "羊毛大衣",
        brand: "示例品牌",
        sizeLabel: "L",
        sizeAssetId: "size-photo",
      },
      loaded.ctx,
    )) as { id: string };

    const result = (await loaded.capabilities.call(
      "preview.generate",
      {
        scene: "apparel",
        subjectAssetId: "subject",
        purchaseId: purchase.id,
        sizeChart: [{ label: "L", measurements: { chestCm: 112 } }],
      },
      loaded.ctx,
    )) as { status: string; assetId: string; url: string; prompt: string };

    expect(result.status).toBe("succeeded");
    expect(result.url).toBe(`/api/assets/${result.assetId}`);
    expect(prompts[0]).toContain("height 175 cm");
    expect(prompts[0]).toContain("garment: 羊毛大衣");
    expect(prompts[0]).toContain("requested size: L");
    expect(prompts[0]).toContain("Image 2: historical size tag for size information only");
    expect(new TextDecoder().decode(assets.peek(result.assetId)?.bytes ?? new Uint8Array())).toBe(
      "generated-image",
    );
    db.close();
  });

  it("资源不存在时返回失败结果", async () => {
    const { db, loaded } = setup(createGenerator([]));
    const result = (await loaded.capabilities.call(
      "preview.generate",
      { scene: "hair", subjectAssetId: "missing" },
      loaded.ctx,
    )) as { status: string; message: string };
    expect(result.status).toBe("failed");
    expect(result).toMatchObject({ error: { code: "preview_asset_not_found", retryable: false } });
    db.close();
  });
});
