import type {
  AnyCapability,
  AssetInfo,
  AssetStore,
  Ctx,
  DataClass,
  ImageCap,
  ImageGenerator,
  ImageRequest,
  ModuleRegistrar,
  ProfileView,
  PurchaseRecord,
  Repository,
  StoredAsset,
} from "@freestyle/sdk";
import { describe, expect, it } from "vitest";
import preview, { createPreviewModule, type PreviewCacheRow } from "../src/index";

class MemoryAssets implements AssetStore {
  private readonly items = new Map<string, StoredAsset>();
  private seq = 0;

  seed(id: string, content: string, mime = "image/jpeg"): AssetInfo {
    const bytes = new TextEncoder().encode(content);
    const info: AssetInfo = {
      id,
      mime,
      bytes: bytes.byteLength,
      sha256: `mock-${id}`,
      createdAt: "2026-12-13T00:00:00.000Z",
      url: `/api/assets/${id}`,
    };
    this.items.set(id, { info, bytes });
    return info;
  }

  delete(id: string): void {
    this.items.delete(id);
  }

  async put(bytes: Uint8Array, mime: string): Promise<AssetInfo> {
    this.seq += 1;
    const id = `generated-${this.seq}`;
    const info: AssetInfo = {
      id,
      mime,
      bytes: bytes.byteLength,
      sha256: `sha-${id}`,
      createdAt: "2026-12-13T00:00:00.000Z",
      url: `/api/assets/${id}`,
    };
    this.items.set(id, { info, bytes });
    return info;
  }

  async get(id: string): Promise<StoredAsset | undefined> {
    return this.items.get(id);
  }
}

class MemoryPreviewCacheRepository implements Repository {
  readonly rows = new Map<string, PreviewCacheRow>();

  private assertPrefix(sql: string): void {
    const tableMatches = [
      ...sql.matchAll(/\b(?:from|into|join)\s+("?)([a-z_][a-z0-9_]*)\1/gi),
      ...sql.matchAll(/\bupdate\s+("?)([a-z_][a-z0-9_]*)\1\s+set\b/gi),
    ];
    for (const match of tableMatches) {
      const table = match[2] ?? "";
      if (!table.startsWith("preview_")) {
        throw new Error(`repository_table_forbidden:${table}`);
      }
    }
  }

  async all<T = unknown>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    this.assertPrefix(sql);
    const row = await this.get<T>(sql, params);
    return row ? [row] : [];
  }

  async get<T = unknown>(sql: string, params: readonly unknown[] = []): Promise<T | undefined> {
    this.assertPrefix(sql);
    if (/from\s+preview_cache\s+where\s+cache_key\s*=\s*\?/i.test(sql)) {
      const key = String(params[0] ?? "");
      return this.rows.get(key) as T | undefined;
    }
    return undefined;
  }

  async run(sql: string, params: readonly unknown[] = []): Promise<void> {
    this.assertPrefix(sql);
    if (/insert\s+into\s+preview_cache/i.test(sql)) {
      const row: PreviewCacheRow = {
        cache_key: String(params[0]),
        spec_json: String(params[1]),
        provider: String(params[2]),
        model: String(params[3]),
        asset_id: String(params[4]),
        url: String(params[5]),
        mime: String(params[6]),
        label: params[7] === null || params[7] === undefined ? null : String(params[7]),
        prompt: String(params[8]),
        created_at: String(params[9]),
        last_hit_at: String(params[10]),
      };
      const existing = this.rows.get(row.cache_key);
      this.rows.set(row.cache_key, existing ? { ...row, created_at: existing.created_at } : row);
      return;
    }
    if (
      /update\s+preview_cache\s+set\s+last_hit_at\s*=\s*\?\s+where\s+cache_key\s*=\s*\?/i.test(sql)
    ) {
      const lastHitAt = String(params[0]);
      const key = String(params[1]);
      const existing = this.rows.get(key);
      if (existing) {
        this.rows.set(key, { ...existing, last_hit_at: lastHitAt });
      }
      return;
    }
    if (/delete\s+from\s+preview_cache\s+where\s+cache_key\s*=\s*\?/i.test(sql)) {
      this.rows.delete(String(params[0]));
    }
  }

  async transaction<T>(work: (repository: Repository) => Promise<T>): Promise<T> {
    return work(this);
  }
}

interface HarnessOptions {
  readonly generator?: ImageGenerator;
  readonly profile?: ProfileView;
  readonly purchases?: readonly PurchaseRecord[];
  readonly customModule?: ReturnType<typeof createPreviewModule>;
}

function createHarness(options: HarnessOptions = {}) {
  const assets = new MemoryAssets();
  const repository = new MemoryPreviewCacheRepository();
  const capabilities = new Map<string, AnyCapability>();
  let currentProfile: ProfileView = options.profile ?? {
    body: { heightCm: 170, weightKg: 60, chestCm: 92, shoulderWidthCm: 40 },
  };
  const purchases = [...(options.purchases ?? [])];

  const ports = new Map<string, unknown>([["AssetStore", assets]]);
  if (options.generator) {
    ports.set("ImageGenerator", options.generator);
  }

  const registrar: ModuleRegistrar = {
    repository,
    packs: {
      get: () => undefined,
      list: () => [],
    },
    ports: {
      get: <T>(name: string) => ports.get(name) as T | undefined,
    },
    capability(capability) {
      capabilities.set(capability.id, capability);
    },
    on: () => undefined,
    scorer: () => undefined,
    filter: () => undefined,
  };

  const mod = options.customModule ?? preview;
  mod.register(registrar);

  const ctx: Ctx = {
    call: async (id) => {
      if (id === "profile.get") {
        return currentProfile;
      }
      if (id === "history.list") {
        return { purchases, feedback: [] };
      }
      throw new Error(`unexpected_capability:${id}`);
    },
    emit: () => undefined,
    now: () => new Date("2026-12-13T10:00:00.000Z"),
  };

  async function call<T>(id: string, input?: unknown): Promise<T> {
    const cap = capabilities.get(id);
    if (!cap) {
      throw new Error(`capability_missing:${id}`);
    }
    const parsed = cap.input.parse(input);
    const result = await cap.handler(parsed, ctx);
    return cap.output.parse(result) as T;
  }

  return {
    assets,
    repository,
    capabilities,
    call,
    setProfile(next: ProfileView) {
      currentProfile = next;
    },
  };
}

function createFakeGenerator(config: {
  id?: string;
  label?: string;
  model?: string;
  requests?: ImageRequest[];
}): ImageGenerator {
  let count = 0;
  return {
    id: config.id ?? "openai",
    label: config.label ?? "OpenAI GPT Image",
    model: config.model ?? "gpt-image-1",
    capabilities: new Set<ImageCap>(["text_to_image", "reference_images"]),
    dataLeavesDevice: true,
    dataClasses: new Set<DataClass>(["photos"]),
    generate: async (request) => {
      count += 1;
      config.requests?.push(request);
      return [
        {
          mime: "image/png",
          base64: Buffer.from(`img-${config.id ?? "openai"}-${count}`).toString("base64"),
        },
      ];
    },
    submit: async () => ({ id: "job-1", adapterId: config.id ?? "openai" }),
    poll: async () => ({ status: "pending" }),
  };
}

describe("module-preview 比例约束、Spec 缓存与成本估算", () => {
  it("保留 preview.generate 的 side_effect 风险等级且声明了 preview_ 表前缀迁移", () => {
    const { capabilities } = createHarness();
    expect(capabilities.get("preview.generate")?.risk).toBe("side_effect");
    expect(capabilities.get("preview.status")?.risk).toBe("read");
    expect(capabilities.get("preview.estimate")?.risk).toBe("read");
    expect(preview.manifest.storage?.tablePrefix).toBe("preview_");
    expect(preview.migrations?.[0]?.up.some((sql) => sql.includes("preview_cache"))).toBe(true);
  });

  it("携带比例校准参数或合成底图时向 Prompt 注入严格物理比例约束", async () => {
    const requests: ImageRequest[] = [];
    const { assets, call } = createHarness({
      generator: createFakeGenerator({ requests }),
    });
    assets.seed("subject-1", "full-body-photo");
    assets.seed("garment-1", "tshirt-photo");
    assets.seed("composite-1", "canvas-drag-composite");

    const result = await call<{ status: string; prompt: string }>("preview.generate", {
      scene: "apparel",
      subjectAssetId: "subject-1",
      referenceAssetIds: ["garment-1"],
      compositeAssetId: "composite-1",
      title: "重磅纯棉短袖",
      sizeLabel: "M",
      calibration: {
        photo: { imageWidth: 1080, imageHeight: 1920 },
        anchors: {
          headTopY: 0.08,
          footBottomY: 0.92,
          shoulderLeftX: 0.34,
          shoulderRightX: 0.66,
        },
        body: { torsoLengthCm: 42 },
        garment: {
          garmentLengthCm: 56,
          garmentShoulderCm: 44,
          garmentChestCm: 100,
          sleeveLengthCm: 21,
        },
      },
    });

    expect(result.status).toBe("succeeded");
    expect(requests).toHaveLength(1);
    const prompt = requests[0]?.prompt ?? "";
    expect(prompt).toContain("STRICT PROPORTION LOCK");
    expect(prompt).toContain("COMPOSITE BASE LOCK");
    expect(prompt).toContain("CALIBRATED GARMENT BOUNDARIES");
    expect(prompt).toContain("overlayHeightRatio=");
    expect(prompt).toContain("衣摆位于腰线下方约 14cm，覆盖臀部上缘");
    expect(prompt).toContain("locked sleeve length: 21 cm");
    expect(requests[0]?.references).toHaveLength(3);
  });

  it("缓存首次未命中 -> 二次命中免调用 ImageGenerator -> forceRefresh 穿透重建", async () => {
    const requests: ImageRequest[] = [];
    const { assets, call } = createHarness({
      generator: createFakeGenerator({ requests }),
    });
    assets.seed("subject-1", "portrait-bytes-v1");
    assets.seed("garment-1", "coat-bytes-v1");

    const payload = {
      scene: "apparel" as const,
      subjectAssetId: "subject-1",
      referenceAssetIds: ["garment-1"],
      title: "风衣",
      sizeLabel: "L",
      width: 1024,
      height: 1536,
    };

    const beforeEstimate = await call<{
      cacheHit: boolean;
      estimatedCostUsd: { min: number; max: number };
    }>("preview.estimate", payload);
    expect(beforeEstimate.cacheHit).toBe(false);
    expect(beforeEstimate.estimatedCostUsd).toEqual({ min: 0.016, max: 0.25 });

    const first = await call<{
      status: string;
      assetId: string;
      cached?: boolean;
      cacheKey?: string;
    }>("preview.generate", payload);
    expect(first.status).toBe("succeeded");
    expect(first.cached).toBe(false);
    expect(first.cacheKey).toBeTruthy();
    expect(requests).toHaveLength(1);

    const afterEstimate = await call<{
      cacheHit: boolean;
      cachedAssetId?: string;
      estimatedCostUsd: { min: number; max: number };
    }>("preview.estimate", payload);
    expect(afterEstimate.cacheHit).toBe(true);
    expect(afterEstimate.cachedAssetId).toBe(first.assetId);
    expect(afterEstimate.estimatedCostUsd).toEqual({ min: 0, max: 0 });

    const second = await call<{
      status: string;
      assetId: string;
      cached?: boolean;
      cacheKey?: string;
    }>("preview.generate", payload);
    expect(second.status).toBe("succeeded");
    expect(second.cached).toBe(true);
    expect(second.assetId).toBe(first.assetId);
    expect(second.cacheKey).toBe(first.cacheKey);
    expect(requests).toHaveLength(1);

    const refreshed = await call<{
      status: string;
      assetId: string;
      cached?: boolean;
    }>("preview.generate", { ...payload, forceRefresh: true });
    expect(refreshed.status).toBe("succeeded");
    expect(refreshed.cached).toBe(false);
    expect(refreshed.assetId).not.toBe(first.assetId);
    expect(requests).toHaveLength(2);

    const third = await call<{
      status: string;
      assetId: string;
      cached?: boolean;
    }>("preview.generate", payload);
    expect(third.cached).toBe(true);
    expect(third.assetId).toBe(refreshed.assetId);
    expect(requests).toHaveLength(2);
  });

  it("缓存资产在 AssetStore 丢失时自动失效并重新生图", async () => {
    const requests: ImageRequest[] = [];
    const { assets, repository, call } = createHarness({
      generator: createFakeGenerator({ requests }),
    });
    assets.seed("subject-1", "portrait-bytes");

    const payload = {
      scene: "hair" as const,
      subjectAssetId: "subject-1",
      notes: "日系短发",
    };

    const first = await call<{ assetId: string; cached?: boolean }>("preview.generate", payload);
    expect(first.cached).toBe(false);
    expect(requests).toHaveLength(1);
    expect(repository.rows.size).toBe(1);

    assets.delete(first.assetId);

    const estimateAfterDelete = await call<{ cacheHit: boolean }>("preview.estimate", payload);
    expect(estimateAfterDelete.cacheHit).toBe(false);

    const rebuilt = await call<{ assetId: string; cached?: boolean }>("preview.generate", payload);
    expect(rebuilt.cached).toBe(false);
    expect(rebuilt.assetId).not.toBe(first.assetId);
    expect(requests).toHaveLength(2);

    const hitAgain = await call<{ assetId: string; cached?: boolean }>("preview.generate", payload);
    expect(hitAgain.cached).toBe(true);
    expect(hitAgain.assetId).toBe(rebuilt.assetId);
    expect(requests).toHaveLength(2);
  });

  it("支持 OpenAI、Gemini Nano Banana、Cloudflare 价表与自定义覆盖成本估算", async () => {
    const openaiHarness = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-1" }),
    });
    const openaiStatus = await openaiHarness.call<{
      configured: boolean;
      estimatedCostUsd?: { min: number; max: number };
      cacheHit?: boolean;
    }>("preview.status", {});
    expect(openaiStatus.configured).toBe(true);
    expect(openaiStatus.estimatedCostUsd).toEqual({ min: 0.016, max: 0.25 });

    const openaiSquare = await openaiHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
    }>("preview.estimate", { width: 1024, height: 1024 });
    expect(openaiSquare.estimatedCostUsd).toEqual({ min: 0.011, max: 0.167 });

    const geminiHarness = createHarness({
      generator: createFakeGenerator({ id: "google", model: "gemini-2.5-flash-image" }),
    });
    const geminiEstimate = await geminiHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
    }>("preview.estimate", { width: 1024, height: 1024 });
    expect(geminiEstimate.estimatedCostUsd).toEqual({ min: 0.039, max: 0.039 });

    const nanoPro4kHarness = createHarness({
      generator: createFakeGenerator({ id: "google", model: "gemini-3-pro-image-preview" }),
    });
    const nanoPro4k = await nanoPro4kHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
    }>("preview.estimate", { width: 4096, height: 4096 });
    expect(nanoPro4k.estimatedCostUsd).toEqual({ min: 0.24, max: 0.24 });

    const cfHarness = createHarness({
      generator: createFakeGenerator({
        id: "cloudflare",
        model: "@cf/black-forest-labs/flux-1-schnell",
      }),
    });
    const cfStatus = await cfHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
    }>("preview.status", { width: 1024, height: 1024 });
    expect(cfStatus.estimatedCostUsd).toEqual({ min: 0, max: 0.004 });

    const customHarness = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-1" }),
      customModule: createPreviewModule({
        pricingOverrides: [
          {
            id: "custom-override",
            modelPattern: /gpt-image-1/i,
            costUsd: { min: 0.05, max: 0.09 },
            note: "自定义企业协议价",
          },
        ],
      }),
    });
    const overridden = await customHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
      pricingNote?: string;
    }>("preview.status", {});
    expect(overridden.estimatedCostUsd).toEqual({ min: 0.05, max: 0.09 });
    expect(overridden.pricingNote).toBe("自定义企业协议价");
  });
});
