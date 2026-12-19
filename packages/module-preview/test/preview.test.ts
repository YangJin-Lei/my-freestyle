import type {
  AnyCapability,
  AssetInfo,
  AssetStore,
  Ctx,
  DataClass,
  FitEvaluatorPort,
  ImageCap,
  ImageGenerator,
  ImageRequest,
  ModuleRegistrar,
  PreviewGenerateResult,
  ProfileView,
  PurchaseRecord,
  Repository,
  StoredAsset,
} from "@freestyle/sdk";
import { describe, expect, it, vi } from "vitest";
import preview, {
  buildPrompt,
  buildPromptParts,
  createPreviewModule,
  DEFAULT_USD_TO_CNY,
  type PreviewCacheRow,
} from "../src/index";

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
  readonly evaluator?: FitEvaluatorPort;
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
  if (options.evaluator) ports.set("FitEvaluatorPort", options.evaluator);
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
  const guideInput = {
    scene: "apparel",
    subjectAssetId: "guide-subject",
    referenceAssetIds: ["guide-garment"],
    category: "cotton tee",
    calibration: {
      photo: { imageWidth: 1024, imageHeight: 1536 },
      anchors: { headTopY: 0.02, footBottomY: 0.96, shoulderY: 0.19 },
      body: { heightCm: 177 },
      garment: { garmentLengthCm: 66, garmentShoulderCm: 50, garmentChestCm: 112 },
    },
  } as const;

  it("defaults calibrated apparel to a server guide and Sunburst low, respecting overrides and cache keys", async () => {
    const requests: ImageRequest[] = [];
    const imageBase64 = Buffer.from("placement").toString("base64");
    const composeVisualGuide = vi.fn<NonNullable<FitEvaluatorPort["composeVisualGuide"]>>(
      async () => ({ mime: "image/png", imageBase64, width: 1024, height: 1536 }),
    );
    const { call, assets, repository } = createHarness({
      generator: {
        ...createFakeGenerator({ requests, model: "openai/gpt-image-2.6-sunburst" }),
        maxReferences: 3,
      },
      evaluator: {
        composeVisualGuide,
        scoreCandidates: async () => undefined,
        summarizePreferences: async () => undefined,
      },
    });
    assets.seed("guide-subject", "person");
    assets.seed("guide-garment", "tee");
    assets.seed("composite", "placement", "image/png");
    type Quote = { costBreakdown: { referenceImageCount: number }; cacheKey: string };
    type Generation = Extract<typeof PreviewGenerateResult._output, { status: "succeeded" }>;
    const disabled = { ...guideInput, visualGuideMode: "off" };
    const offQuote = await call<Quote>("preview.estimate", disabled);
    const off = await call<Generation>("preview.generate", disabled);
    expect(off.cacheKey).toBe(offQuote.cacheKey);
    expect(requests[0]?.references).toHaveLength(2);
    expect(composeVisualGuide).not.toHaveBeenCalled();
    const auto = { ...guideInput, visualGuideMode: "auto_server" };
    const quote = await call<Quote>("preview.estimate", guideInput);
    expect(
      await call("preview.estimate", {
        calibration: guideInput.calibration,
        referenceImageCount: 2,
      }),
    ).toMatchObject({ costBreakdown: { referenceImageCount: 3 } });
    expect(quote.costBreakdown.referenceImageCount).toBe(
      offQuote.costBreakdown.referenceImageCount + 1,
    );
    const guided = await call<Generation>("preview.generate", guideInput);
    expect(requests[1]?.execution?.complexity).toBe("low");
    expect(await call("preview.generate", auto)).toMatchObject({
      cached: true,
      cacheKey: guided.cacheKey,
    });
    expect(await call("preview.generate", { ...guideInput, complexity: "high" })).toMatchObject({
      cached: false,
    });
    expect(requests[2]?.execution?.complexity).toBe("high");
    expect(guided.cacheKey).toBe(quote.cacheKey);
    expect(guided.cacheKey).not.toBe(off.cacheKey);
    expect(guided.proportion?.anchor).toEqual(off.proportion?.anchor);
    expect(guided.proportion?.estimatedDrapeTakeupCm).toBe(2);
    expect(composeVisualGuide).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectBase64: Buffer.from("person").toString("base64"),
        garmentBase64: Buffer.from("tee").toString("base64"),
        anchor: expect.objectContaining({ bottomY: off.proportion?.anchor.bottomY }),
      }),
    );
    expect(requests[1]?.references?.[2]).toMatchObject({
      role: "visual_guide",
      uri: `data:image/png;base64,${imageBase64}`,
    });
    expect(requests[1]?.prompt).toContain(
      "Image 3: 2D SPATIAL GUIDE. Match its exact hem termination height",
    );
    expect(requests[1]?.prompt).toContain("real fabric and construction from Image 2");
    const client = {
      ...guideInput,
      visualGuideMode: "client_composite",
      visualGuideAssetId: "composite",
    };
    const first = await call<Generation>("preview.generate", client);
    expect(first.cacheKey).not.toBe(guided.cacheKey);
    expect(repository.rows.get(first.cacheKey ?? "")?.spec_json).toContain(
      '"visualGuideMode":"client_composite"',
    );
    expect((await call<Generation>("preview.generate", client)).cached).toBe(true);
    assets.seed("composite", "changed pixels", "image/png");
    const next = await call<Generation>("preview.generate", client);
    expect(next.cached).toBe(false);
    expect(next.cacheKey).not.toBe(first.cacheKey);
  });

  it.each([false, true])(
    "falls back without exceeding reference limits (limit binding: %s)",
    async (limited) => {
      const requests: ImageRequest[] = [];
      const composeVisualGuide = vi.fn(async () => {
        throw new Error("offline");
      });
      const { call, assets } = createHarness({
        generator: { ...createFakeGenerator({ requests }), maxReferences: limited ? 2 : 3 },
        evaluator: {
          composeVisualGuide,
          scoreCandidates: async () => undefined,
          summarizePreferences: async () => undefined,
        },
      });
      assets.seed("guide-subject", "person");
      assets.seed("guide-garment", "tee");
      const input = { ...guideInput, visualGuideMode: "auto_server" };
      const warning = limited
        ? "visual_guide_reference_limit"
        : "visual_guide_evaluator_unavailable";
      expect(await call("preview.estimate", input)).toMatchObject({ warnings: [warning] });
      expect(await call("preview.generate", input)).toMatchObject({
        status: "succeeded",
        warnings: [warning],
      });
      expect(requests[0]?.references).toHaveLength(2);
      expect(requests[0]?.prompt).not.toContain("2D SPATIAL GUIDE");
      expect(composeVisualGuide).toHaveBeenCalledTimes(limited ? 0 : 2);
      const fallback = await call("preview.generate", guideInput);
      expect(fallback).toMatchObject({ status: "succeeded", cached: true });
      expect(composeVisualGuide).toHaveBeenCalledTimes(limited ? 0 : 3);
    },
  );

  it("keeps the client composite on A when B changes physical garment dimensions", async () => {
    const requests: ImageRequest[] = [];
    const { call, assets } = createHarness({ generator: createFakeGenerator({ requests }) });
    assets.seed("guide-subject", "person");
    assets.seed("guide-garment", "tee");
    assets.seed("client-guide", "overlay", "image/png");
    expect(
      await call("preview.generate", {
        ...guideInput,
        visualGuideMode: "client_composite",
        visualGuideAssetId: "client-guide",
        candidateCount: 2,
        abMode: "compare_spec",
        compareGarment: { garmentLengthCm: 76 },
      }),
    ).toMatchObject({ status: "succeeded", warnings: ["visual_guide_compare_spec_mismatch"] });
    expect(requests.map((request) => request.references?.length).sort()).toEqual([2, 3]);
  });
  it("按去重后的真实角色引用图片，并在无底图时保留文字单品和冻结坐标", async () => {
    const requests: ImageRequest[] = [];
    const { assets, call } = createHarness({ generator: createFakeGenerator({ requests }) });
    assets.seed("subject", "person");
    assets.seed("chart", "chart");
    assets.seed("coat", "coat");
    const result = await call<{ status: string; prompt: string }>("preview.generate", {
      scene: "outfit",
      subjectAssetId: "subject",
      hasCompositeBase: true,
      referenceAssetIds: ["coat", "chart", "coat", "legacy-asset-omitted-by-explicit-roles"],
      referenceRoles: [
        { assetId: "subject", role: "subject" },
        { assetId: "coat", role: "outfit_item", slot: "outerwear" },
        { assetId: "chart", role: "size_chart" },
      ],
      outfitItems: [
        {
          assetId: "coat",
          slot: "outerwear",
          fit: "relaxed",
          fabric: "twill",
          sleeveLengthCm: 59,
          layout: { centerX: 0.42, topY: 0.22, widthRatio: 0.33, heightRatio: 0.52 },
          placement: { x: 0.72, y: 0.72 },
        },
        { slot: "accessory", title: "silver ring" },
      ],
    });
    expect(result.status).toBe("succeeded");
    expect(requests[0]?.references?.map((ref) => ref.id)).toEqual(["subject", "coat", "chart"]);
    expect(result.prompt).toContain("Image 2 -> 外套");
    expect(result.prompt).toContain("Image 3: size chart for measurements only.");
    expect(result.prompt).toContain("text description only (no separate product image)");
    expect(result.prompt).toContain("sleeve length 59 cm; fit: relaxed; fabric: twill");
    expect(result.prompt).toContain("centerX=0.42, topY=0.22, widthRatio=0.33, heightRatio=0.52");
    expect(result.prompt).not.toContain("x=0.72");
    expect(result.prompt).not.toContain("proportional layout base");
    expect(result.prompt).not.toContain("Image 3..N");
  });

  it("接受旧比例快照与新衣物参数，使用有效身高并避免混用第二份标定", async () => {
    const { assets, call } = createHarness({ profile: {}, generator: createFakeGenerator({}) });
    assets.seed("person", "portrait");
    assets.seed("tag", "historical-size-tag");
    const calibration = {
      photo: { imageWidth: 900, imageHeight: 1200 },
      anchors: { headTopY: 0.08, footBottomY: 0.92 },
      body: {},
      garment: { garmentLengthCm: 60, garmentShoulderCm: 42, garmentChestCm: 104 },
    };
    const base = { scene: "apparel", subjectAssetId: "person", effectiveHeightCm: 173 };
    const estimated = await call<{ proportion: { garmentLengthCm: number } }>("preview.estimate", {
      ...base,
      calibration,
    });
    expect(estimated.proportion.garmentLengthCm).toBe(60);
    const result = await call<{ prompt: string }>("preview.generate", {
      ...base,
      proportion: estimated.proportion,
      calibration: {
        ...calibration,
        garment: { ...calibration.garment, garmentLengthCm: 98, sleeveLengthCm: 81 },
      },
      referenceRoles: [{ assetId: "tag", role: "history_tag" }],
      sizeLabel: "L",
      item: {
        selectedSize: "M",
        sizeSource: "selected_row",
        fit: "boxy",
        fabric: "denim",
        garmentShoulderCm: 46,
        garmentChestCm: 112,
        sleeveLengthCm: 56,
      },
    });
    expect(result.prompt).toContain("body: height 173 cm");
    expect(result.prompt).toContain("requested size: M (source: selected_row)");
    expect(result.prompt).toContain(
      "length 60 cm, shoulder width 46 cm, chest circumference 112 cm, sleeve length 56 cm",
    );
    expect(result.prompt).toContain("garment fit: boxy");
    expect(result.prompt).toContain("garment fabric: denim");
    expect(result.prompt).toContain("Image 2: historical size tag");
    expect(result.prompt).not.toMatch(/length (?:98|81) cm|target garment design reference/);
  });

  it.each([14, 16])(
    "超过模型的 %s 张去重后参考图上限时，估价和生成返回同一错误",
    async (maxReferences) => {
      const requests: ImageRequest[] = [];
      const generator = { ...createFakeGenerator({ requests }), maxReferences };
      const { assets, call, repository } = createHarness({ generator });
      assets.seed("person", "portrait");
      const ids = Array.from({ length: maxReferences }, (_, i) => `item-${i}`);
      for (const id of ids) assets.seed(id, id);
      const request = { scene: "outfit", subjectAssetId: "person", referenceAssetIds: ids };
      const expected = {
        error: {
          code: "reference_limit_exceeded",
          maxReferences,
          actualReferences: maxReferences + 1,
          retryable: false,
        },
      };
      expect(await call("preview.estimate", request)).toMatchObject(expected);
      expect(await call("preview.generate", request)).toMatchObject({
        status: "failed",
        ...expected,
      });
      expect(requests).toHaveLength(0);
      expect(repository.rows.size).toBe(0);
      expect(
        await call("preview.generate", {
          ...request,
          referenceAssetIds: [...ids.slice(0, -1), ids[0]],
        }),
      ).toMatchObject({ status: "succeeded" });
    },
  );

  it("估价和生成共享真实参数，质量、复杂度、画幅与最终 Prompt 独立使旧缓存失效", async () => {
    const requests: ImageRequest[] = [];
    let complexity = "low";
    const generator: ImageGenerator = {
      ...createFakeGenerator({ requests }),
      resolveOptions: (params) => ({
        aspectRatio: params?.width === params?.height ? "1:1" : "3:4",
        resolution: "2K",
        quality: String(params?.extra?.quality ?? "medium"),
        complexity,
      }),
    };
    const { assets, call, repository } = createHarness({ generator });
    assets.seed("person", "portrait-private-bytes");
    const base = { scene: "apparel", subjectAssetId: "person", width: 900, height: 1200 };
    const initial = await call<{ cacheKey: string }>("preview.generate", base);
    expect(await call("preview.estimate", base)).toMatchObject({
      cacheKey: initial.cacheKey,
      cacheHit: true,
    });
    const high = { ...base, quality: "high" };
    const priced = await call<{ cacheKey: string }>("preview.estimate", high);
    expect(priced).toMatchObject({ cacheHit: false, resolution: { width: 1536, height: 2048 } });
    expect(await call("preview.generate", high)).toMatchObject({
      cacheKey: priced.cacheKey,
      cached: false,
    });
    expect(requests[1]?.execution).toEqual({
      aspectRatio: "3:4",
      resolution: "2K",
      quality: "high",
      complexity: "low",
    });
    complexity = "high";
    expect(await call("preview.estimate", high)).toMatchObject({ cacheHit: false });
    expect(await call("preview.generate", high)).toMatchObject({ cached: false });
    expect(
      await call("preview.generate", { ...high, notes: "new prompt instruction" }),
    ).toMatchObject({ cached: false });
    expect(await call("preview.generate", { ...high, height: 900 })).toMatchObject({
      cached: false,
    });
    expect(requests[2]?.execution?.complexity).toBe("high");
    expect(requests).toHaveLength(5);
    const spec = repository.rows.get(initial.cacheKey)?.spec_json ?? "";
    expect(JSON.parse(spec)).toMatchObject({
      version: 2,
      promptSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      references: [{ role: "subject", mime: "image/jpeg", contentSha256: expect.any(String) }],
    });
    expect(spec).not.toMatch(/portrait-private-bytes|data:image|base64|customer metrics/);
    expect(repository.rows.get(initial.cacheKey)?.prompt).toBe("");
  });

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
    expect(prompt).toContain("Image 2: proportional layout base");
    expect(prompt).toContain("CALIBRATED GARMENT BOUNDARIES");
    expect(prompt).toContain("overlayHeightRatio=");
    expect(prompt).toContain("hem physical landing: target bottomY=");
    expect(prompt).toContain("calibrated sleeve length: 21 cm");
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
      estimatedCostCny: { min: number; max: number };
      usdToCny: number;
      currencyDisplay: string;
      costBreakdown: {
        referenceImageCount: number;
        outputUsd: { min: number; max: number };
        inputImagesUsd: { min: number; max: number };
      };
    }>("preview.estimate", payload);
    expect(beforeEstimate.cacheHit).toBe(false);
    expect(beforeEstimate.usdToCny).toBe(DEFAULT_USD_TO_CNY);
    expect(beforeEstimate.costBreakdown).toEqual({
      referenceImageCount: 2,
      outputUsd: { min: 0.016, max: 0.25 },
      inputImagesUsd: { min: 0.01, max: 0.02 },
    });
    expect(beforeEstimate.estimatedCostUsd).toEqual({ min: 0.026, max: 0.27 });
    expect(beforeEstimate.estimatedCostCny).toEqual({ min: 0.17, max: 1.8 });
    expect(beforeEstimate.currencyDisplay).toBe("约 ¥0.17 ~ ¥1.80");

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
      estimatedCostCny: { min: number; max: number };
      currencyDisplay: string;
    }>("preview.estimate", payload);
    expect(afterEstimate.cacheHit).toBe(true);
    expect(afterEstimate.cachedAssetId).toBe(first.assetId);
    expect(afterEstimate.estimatedCostUsd).toEqual({ min: 0, max: 0 });
    expect(afterEstimate.estimatedCostCny).toEqual({ min: 0, max: 0 });
    expect(afterEstimate.currencyDisplay).toBe("¥0.00（命中本地缓存）");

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

    const sunburstHarness = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-2.6-sunburst" }),
    });
    const sunburstEstimate = await sunburstHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
      estimatedCostCny?: { min: number; max: number };
      pricingNote?: string;
    }>("preview.estimate", { width: 1024, height: 1536 });
    expect(sunburstEstimate.estimatedCostUsd).toEqual({ min: 0.025, max: 0.211 });
    expect(sunburstEstimate.estimatedCostCny).toEqual({ min: 0.17, max: 1.41 });
    expect(sunburstEstimate.pricingNote).toContain("gpt-image-2.6-sunburst");

    const flareHarness = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-2.6-flare" }),
    });
    const flareEstimate = await flareHarness.call<{
      estimatedCostUsd?: { min: number; max: number };
      pricingNote?: string;
    }>("preview.estimate", { width: 1024, height: 1024 });
    expect(flareEstimate.estimatedCostUsd).toEqual({ min: 0.025, max: 0.211 });
    expect(flareEstimate.pricingNote).toContain("gpt-image-2.6-flare");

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

  it("支持 GPT-Image-2.6/2.5 质量档位、多参考图拆项计价、低价 CNY 保底及汇率覆盖", async () => {
    const gpt26 = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-2.6-sunburst" }),
    });
    for (const [quality, expectedUsd] of [
      ["low", 0.025],
      ["medium", 0.043],
      ["high", 0.053],
      ["x-high", 0.094],
      ["max", 0.211],
    ] as const) {
      const res = await gpt26.call<{
        estimatedCostUsd?: { min: number; max: number };
        estimatedCostCny?: { min: number; max: number };
        costBreakdown?: {
          referenceImageCount: number;
          outputUsd: { min: number; max: number };
          inputImagesUsd: { min: number; max: number };
        };
      }>("preview.estimate", { quality, referenceImageCount: 3 });

      expect(res.costBreakdown).toEqual({
        referenceImageCount: 3,
        outputUsd: { min: expectedUsd, max: expectedUsd },
        inputImagesUsd: { min: 0.015, max: 0.03 },
      });
      expect(res.estimatedCostUsd).toEqual({
        min: Math.round((expectedUsd + 0.015) * 10_000) / 10_000,
        max: Math.round((expectedUsd + 0.03) * 10_000) / 10_000,
      });
      expect(res.estimatedCostCny?.min).toBeGreaterThanOrEqual(0.01);
    }

    // GPT-Image-2.5 low 档 ($0.006 -> ¥0.04)，验证低价档位不被舍入成 ¥0.00
    const gpt25 = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-2.5-flare" }),
    });
    const low25 = await gpt25.call<{
      estimatedCostUsd?: { min: number; max: number };
      estimatedCostCny?: { min: number; max: number };
      currencyDisplay?: string;
    }>("preview.estimate", { quality: "low", referenceImageCount: 0 });
    expect(low25.estimatedCostUsd).toEqual({ min: 0.006, max: 0.006 });
    expect(low25.estimatedCostCny).toEqual({ min: 0.04, max: 0.04 });
    expect(low25.currencyDisplay).toBe("约 ¥0.04");

    // 自定义 usdToCny 汇率覆盖（7.20）
    const customRateHarness = createHarness({
      generator: createFakeGenerator({ id: "openai", model: "gpt-image-2.5-sunburst" }),
      customModule: createPreviewModule({ usdToCny: 7.2 }),
    });
    const medCustom = await customRateHarness.call<{
      usdToCny?: number;
      estimatedCostCny?: { min: number; max: number };
    }>("preview.estimate", { quality: "medium", referenceImageCount: 0 });
    expect(medCustom.usdToCny).toBe(7.2);
    expect(medCustom.estimatedCostCny).toEqual({ min: 0.09, max: 0.09 });
  });

  it("同一用户更换不同上衣或穿搭单品时，Prompt 前半段静态前缀字节级完全一致", () => {
    const profileA: ProfileView = {
      body: { heightCm: 175, weightKg: 70, chestCm: 100, shoulderWidthCm: 44 },
    };
    const profileBReordered: ProfileView = {
      body: { shoulderWidthCm: 44, chestCm: 100, weightKg: 70, heightCm: 175 },
    };

    const parts1 = buildPromptParts(
      {
        scene: "apparel",
        title: "重磅纯棉短袖",
        brand: "BrandA",
        sizeLabel: "M",
        sizeChart: [{ label: "M", measurements: { chestCm: 108, lengthCm: 68 } }],
        itemNames: [],
        itemCategories: [],
        notes: "自然垂坠",
      },
      profileA,
    );
    const parts2 = buildPromptParts(
      {
        scene: "apparel",
        title: "羊绒长款大衣",
        brand: "BrandB",
        sizeLabel: "L",
        sizeChart: [{ label: "L", measurements: { lengthCm: 112, chestCm: 118 } }],
        itemNames: [],
        itemCategories: [],
        hasCompositeBase: true,
        notes: "街头日光",
      },
      profileBReordered,
    );

    expect(parts1.staticPrefix).toBe(parts2.staticPrefix);
    expect(parts1.staticPrefix).toContain("Image 1 (subject benchmark)");
    expect(parts1.staticPrefix).toContain("STRICT PROPORTION LOCK");
    expect(parts1.dynamicSuffix).not.toBe(parts2.dynamicSuffix);

    const full1 = buildPrompt(
      {
        scene: "apparel",
        title: "重磅纯棉短袖",
        sizeChart: [],
        itemNames: [],
        itemCategories: [],
      },
      profileA,
    );
    expect(full1.startsWith(parts1.staticPrefix)).toBe(true);
  });

  it("支持 OpenRouter 带前缀模型与 Gemini Nano Banana 3 双币种计价命中", async () => {
    const orSunburst = createHarness({
      generator: createFakeGenerator({
        id: "openrouter",
        model: "openai/gpt-image-2.6-sunburst",
      }),
    });
    const sunburstMedium = await orSunburst.call<{
      estimatedCostUsd?: { min: number; max: number };
      pricingNote?: string;
    }>("preview.estimate", { quality: "medium", referenceImageCount: 0 });
    expect(sunburstMedium.estimatedCostUsd).toEqual({ min: 0.043, max: 0.043 });
    expect(sunburstMedium.pricingNote).toContain("gpt-image-2.6");

    for (const [referenceImageCount, inputMax, expectedMax] of [
      [2, 0.02, 0.063],
      [3, 0.036, 0.079],
    ] as const) {
      const quote = await orSunburst.call<{
        estimatedCostUsd: { min: number; max: number };
        costBreakdown: { inputImagesUsd: { min: number; max: number } };
      }>("preview.estimate", { quality: "medium", referenceImageCount });
      expect(quote.estimatedCostUsd.max).toBe(expectedMax);
      expect(quote.costBreakdown.inputImagesUsd.max).toBe(inputMax);
      const orFlare26 = createHarness({
        generator: createFakeGenerator({
          id: "openrouter",
          model: "openai/gpt-image-2.6-flare",
        }),
      });
      const flareQuote = await orFlare26.call<typeof quote>("preview.estimate", {
        quality: "medium",
        referenceImageCount,
      });
      expect(flareQuote.estimatedCostUsd).toEqual(quote.estimatedCostUsd);
      expect(flareQuote.costBreakdown).toEqual(quote.costBreakdown);
    }

    const orFlare25 = createHarness({
      generator: createFakeGenerator({
        id: "openrouter",
        model: "openai/gpt-image-2.5-flare",
      }),
    });
    const flare25Low = await orFlare25.call<{
      estimatedCostUsd?: { min: number; max: number };
    }>("preview.estimate", { quality: "low", referenceImageCount: 0 });
    expect(flare25Low.estimatedCostUsd).toEqual({ min: 0.006, max: 0.006 });

    const orNb2 = createHarness({
      generator: createFakeGenerator({
        id: "openrouter",
        model: "google/gemini-3.1-flash-image",
      }),
    });
    const nb2 = await orNb2.call<{
      estimatedCostUsd?: { min: number; max: number };
      pricingNote?: string;
    }>("preview.estimate", { width: 1024, height: 1024, referenceImageCount: 0 });
    expect(nb2.estimatedCostUsd).toEqual({ min: 0.067, max: 0.067 });
    expect(nb2.pricingNote).toContain("Nano Banana 2");

    for (const modelName of ["google/gemini-nano-banana-3", "gemini-nano-banana-3"]) {
      const nb3Harness = createHarness({
        generator: createFakeGenerator({ id: "openrouter", model: modelName }),
      });
      const nb3Res = await nb3Harness.call<{
        estimatedCostUsd?: { min: number; max: number };
        pricingNote?: string;
      }>("preview.estimate", { width: 1024, height: 1536, referenceImageCount: 0 });
      expect(nb3Res.estimatedCostUsd).toEqual({ min: 0.101, max: 0.134 });
      expect(nb3Res.pricingNote).toContain("Nano Banana 3");
    }
  });

  it("uses the native Nano Banana 3 output tier and budgets separately for references", async () => {
    const generator = {
      ...createFakeGenerator({ id: "openrouter-image", model: "google/gemini-nano-banana-3" }),
      resolveOptions: () => ({ aspectRatio: "2:3", resolution: "1K" }),
    } satisfies ImageGenerator;
    const harness = createHarness({ generator });
    for (const [referenceImageCount, outputMax, range] of [
      [0, 0.052, { min: 0.0336, max: 0.052 }],
      [2, 0.052, { min: 0.0436, max: 0.072 }],
      [3, 0.052, { min: 0.0486, max: 0.088 }],
    ] as const) {
      const quote = await harness.call<{
        estimatedCostUsd: { min: number; max: number };
        costBreakdown: { outputUsd: { min: number; max: number }; referenceImageCount: number };
      }>("preview.estimate", { width: 1024, height: 1536, referenceImageCount });
      expect(quote.estimatedCostUsd).toEqual(range);
      expect(quote.costBreakdown).toMatchObject({
        referenceImageCount,
        outputUsd: { min: 0.0336, max: outputMax },
      });
    }
  });

  it("注入 cameraPerspective.promptCue 至动态校准区且保持 Block 1 静态前缀不变，切换 distancePreset 自动失效缓存", async () => {
    const requests: ImageRequest[] = [];
    const { assets, call } = createHarness({
      generator: createFakeGenerator({ requests }),
    });
    assets.seed("subject-1", "full-body-photo");
    assets.seed("garment-1", "shirt-photo");

    const baseCalibration = {
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: {
        headTopY: 0.08,
        footBottomY: 0.92,
        shoulderY: 0.22,
        hipY: 0.57,
        shoulderLeftX: 0.34,
        shoulderRightX: 0.66,
      },
      body: { heightCm: 170, chestCm: 92, shoulderCm: 40 },
      garment: { garmentLengthCm: 60, garmentShoulderCm: 44, garmentChestCm: 100 },
    };

    const closeRes = await call<{ status: string; prompt: string; cacheKey?: string }>(
      "preview.generate",
      {
        scene: "apparel",
        subjectAssetId: "subject-1",
        referenceAssetIds: ["garment-1"],
        calibration: {
          ...baseCalibration,
          camera: { distancePreset: "close_mirror" },
        },
      },
    );
    const farRes = await call<{ status: string; prompt: string; cacheKey?: string }>(
      "preview.generate",
      {
        scene: "apparel",
        subjectAssetId: "subject-1",
        referenceAssetIds: ["garment-1"],
        calibration: {
          ...baseCalibration,
          camera: { distancePreset: "far_telephoto" },
        },
      },
    );

    expect(closeRes.status).toBe("succeeded");
    expect(farRes.status).toBe("succeeded");
    expect(requests).toHaveLength(2);
    expect(closeRes.cacheKey).not.toBe(farRes.cacheKey);

    expect(closeRes.prompt).toContain("camera perspective constraint:");
    expect(closeRes.prompt).toContain("close-range");
    expect(farRes.prompt).toContain("far telephoto-range");

    // 确认 Block 1 静态前缀不受 cameraPerspective 注入影响
    const parts = buildPromptParts(
      {
        scene: "apparel",
        sizeChart: [],
        itemNames: [],
        itemCategories: [],
      },
      { body: { heightCm: 170, weightKg: 60, chestCm: 92, shoulderWidthCm: 40 } },
    );
    expect(closeRes.prompt.startsWith(parts.staticPrefix)).toBe(true);
    expect(farRes.prompt.startsWith(parts.staticPrefix)).toBe(true);
  });

  it("短款和长款都以标定下摆为准并保留原照可见裁切", async () => {
    const promptShort = buildPrompt(
      {
        scene: "apparel",
        title: "短款针织开衫",
        sizeChart: [{ label: "S", measurements: { lengthCm: 52 } }],
        itemNames: [],
        itemCategories: [],
        proportion: {
          mode: "full_body",
          confidence: "high",
          confidenceScore: 0.9,
          pxPerCmY: 6.0,
          pxPerCmX: 6.0,
          aspectScaleRatio: 1,
          overlayHeightRatio: 0.25,
          overlayWidthRatio: 0.32,
          shoulderWidthRatio: 0.3,
          anchor: { centerX: 0.5, topY: 0.23, bottomY: 0.48, leftX: 0.34, rightX: 0.66 },
          hemOffsetFromWaistCm: -6,
          hemOffsetFromHipCm: -24,
          hemPlacementDescription: "短款，下摆约在腰线上方 6 cm",
          estimatedWaistY: 0.44,
          estimatedHipY: 0.54,
          garmentLengthCm: 52,
          cameraPerspective: {
            source: "user_preset",
            distanceCategory: "medium",
            pitchAngle: "eye_level",
            frontPlaneMagnification: 1.04,
            torsoLocalScaleUsed: false,
            promptCue: "standard distance",
          },
          warnings: [],
        },
      },
      { body: { heightCm: 170, weightKg: 58 } },
    );

    expect(promptShort).toContain("STRICT PROPORTION LOCK");
    expect(promptShort).toContain("Match the visible crop, background, lighting");
    expect(promptShort).toContain("do not add legs or feet or zoom out");
    expect(promptShort).toContain("extend or shorten the garment body");
    expect(promptShort).toContain("target bottomY=0.48. Start at this coordinate");
    expect(promptShort).toContain("CROPPED GARMENT COVERAGE (REQUIRED)");
    expect(promptShort).toContain("fully exposing the waistband and upper hip");
    expect(promptShort).toContain(
      "preserve the exact original lower garment type (e.g. sweatpants, trousers, skirt) without adding zippers or flies that do not exist in Image 1",
    );
    expect(promptShort).not.toContain("LONG GARMENT COVERAGE");
    expect(promptShort).not.toContain("alter garment length");
    expect(promptShort).not.toContain("studio background");

    const promptLong = buildPrompt(
      {
        scene: "apparel",
        title: "长款风衣",
        sizeChart: [],
        itemNames: [],
        itemCategories: [],
        proportion: {
          mode: "full_body",
          confidence: "high",
          confidenceScore: 0.9,
          pxPerCmY: 6.0,
          pxPerCmX: 6.0,
          aspectScaleRatio: 1,
          overlayHeightRatio: 0.52,
          overlayWidthRatio: 0.38,
          shoulderWidthRatio: 0.32,
          anchor: { centerX: 0.5, topY: 0.23, bottomY: 0.75, leftX: 0.31, rightX: 0.69 },
          hemOffsetFromWaistCm: 36,
          hemOffsetFromHipCm: 8,
          hemPlacementDescription: "中长款，下摆约在大腿中段",
          estimatedWaistY: 0.44,
          estimatedHipY: 0.54,
          garmentLengthCm: 76,
          cameraPerspective: {
            source: "user_preset",
            distanceCategory: "medium",
            pitchAngle: "eye_level",
            frontPlaneMagnification: 1.04,
            torsoLocalScaleUsed: false,
            promptCue: "standard distance",
          },
          warnings: [],
        },
      },
      { body: { heightCm: 185, weightKg: 58 } },
    );

    expect(promptLong).toContain("target bottomY=0.75. Start at this coordinate");
    expect(promptLong).toContain("LONG GARMENT COVERAGE (REQUIRED)");
    expect(promptLong).toContain(
      "Vertically lengthen the garment body below the fixed shoulder line",
    );
    expect(promptLong).toContain(
      "fully cover the waistband, drawstrings, entire hip and crotch line, resting onto the upper thigh",
    );
    expect(promptLong).not.toContain("SHORT GARMENT COVERAGE");
  });

  it("5 档衣长分界：50cm 超短/68cm 常规不被误伤/76cm 盖臀/105cm 过膝大衣，且中性保留原下装类型", () => {
    const input = {
      scene: "apparel" as const,
      title: "同款外套",
      effectiveHeightCm: 175,
      sizeChart: [],
      itemNames: [],
      itemCategories: [],
    };
    const render = (garmentLengthCm: number) =>
      buildPromptParts({ ...input, garment: { garmentLengthCm } }, {});

    const cropped50 = render(50);
    const short62 = render(62);
    const regular68 = render(68);
    const midLong71 = render(71);
    const long76 = render(76);
    const coat105 = render(105);

    expect(cropped50.dynamicSuffix).toContain("CROPPED GARMENT COVERAGE (REQUIRED)");
    expect(cropped50.dynamicSuffix).toContain("exposing the waistband and upper hip");

    expect(short62.dynamicSuffix).toContain("SHORT GARMENT COVERAGE (REQUIRED)");
    expect(short62.dynamicSuffix).toContain("never ride back above the waistband");
    expect(regular68.dynamicSuffix).toContain("REGULAR GARMENT COVERAGE (REQUIRED)");
    expect(regular68.dynamicSuffix).toContain("every drawstring or tie tip");
    expect(regular68.dynamicSuffix).toContain("calibrated mid-hip line");
    expect(regular68.dynamicSuffix).toContain(
      "Never stop above the waistband or leave drawstring ends visible",
    );
    expect(regular68.dynamicSuffix).not.toContain("SHORT GARMENT COVERAGE");

    expect(midLong71.dynamicSuffix).toContain("MID-LONG GARMENT COVERAGE (REQUIRED)");
    expect(midLong71.dynamicSuffix).toContain("clearly past the original top hem");
    expect(midLong71.dynamicSuffix).toContain(
      "Fully cover the waistband, drawstrings, and upper and mid hip toward the crotch",
    );
    expect(midLong71.dynamicSuffix).not.toContain("resting onto the upper thigh");

    expect(long76.dynamicSuffix).toContain("LONG GARMENT COVERAGE (REQUIRED)");
    expect(long76.dynamicSuffix).toContain(
      "fully cover the waistband, drawstrings, entire hip and crotch line, resting onto the upper thigh",
    );

    expect(coat105.dynamicSuffix).toContain("LONG COAT / TRENCH COVERAGE (REQUIRED)");
    expect(coat105.dynamicSuffix).toContain("exactly on the calibrated bottomY line");
    expect(coat105.dynamicSuffix).toContain("knee or upper calf");
    expect(coat105.dynamicSuffix).toContain(
      "Strictly FORBIDDEN to truncate or shrink this coat hem",
    );

    expect(long76.staticPrefix).toBe(regular68.staticPrefix);
    expect(long76.staticPrefix).toContain(
      "Ignore and replace Image 1's original upper-garment hem",
    );
    expect(long76.staticPrefix).toContain("elastic must never make the hem ride up");
    expect(long76.staticPrefix).toContain("LOCAL UPPER-GARMENT EDIT ONLY");
    expect(long76.staticPrefix).toContain("eyes, nose, mouth and teeth");
    expect(long76.staticPrefix).toContain(
      "preserve the exact original lower garment type (e.g. sweatpants, trousers, skirt) without adding zippers or flies that do not exist in Image 1",
    );
    expect(long76.staticPrefix).toContain("Do not redraw, retouch, beautify, sharpen, relight");
    expect(long76.staticPrefix).toContain("NO INVENTED BRANDING OR MICRODETAIL");
    expect(long76.staticPrefix).toContain("approximate shape, placement, and flat color patch");
    expect(long76.staticPrefix).toContain("Never invent, replace, upscale, or sharpen");
    expect(long76.staticPrefix).toContain("any real-world brand name, logo, or symbol");

    const outfit = buildPromptParts(
      { ...input, scene: "outfit", garment: { garmentLengthCm: 76 } },
      {},
    );
    expect(outfit.staticPrefix).toContain("NO INVENTED BRANDING OR MICRODETAIL");
    expect(outfit.staticPrefix).not.toContain("LOCAL UPPER-GARMENT EDIT ONLY");
    expect(outfit.staticPrefix).not.toContain("ABSOLUTE HEM LOCK");
    expect(outfit.dynamicSuffix).not.toContain("GARMENT COVERAGE (REQUIRED)");
  });
});
