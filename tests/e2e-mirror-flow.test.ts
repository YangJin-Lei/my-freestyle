import { lookup } from "node:dns/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLLMProvider } from "../apps/server/src/llm-factory";
import { ImageCap, type ImageGenerator, type Logger } from "../packages/core/src/index";
import { calibrateGarmentProportion } from "../packages/fit-kit/src/index";
import { createHttpApp } from "../packages/interface-http/src/index";
import fitAdvisor from "../packages/module-fit-advisor/src/index";
import history from "../packages/module-history/src/index";
import itemParser from "../packages/module-item-parser/src/index";
import preview from "../packages/module-preview/src/index";
import profile from "../packages/module-profile/src/index";
import recommend from "../packages/module-recommend/src/index";
import wardrobe from "../packages/module-wardrobe/src/index";
import apparel from "../packages/pack-apparel/src/index";
import footwear from "../packages/pack-footwear/src/index";
import hair from "../packages/pack-hair/src/index";
import {
  Config,
  createAssetStore,
  createAuditingFetch,
  createConfirmationIssuer,
  createDynamicLLMProxy,
  createJobStore,
  createProviderRuntime,
  createProviderStore,
  createSqliteRepository,
  exportData,
  loadModules,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "../packages/platform/src/index";

vi.mock("node:dns/promises", { spy: true });

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const tempDirs: string[] = [];

afterEach(async () => {
  vi.mocked(lookup).mockReset();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const CONFIRM_HEADERS = {
  Origin: "http://127.0.0.1:3456",
  "Sec-Fetch-Site": "same-origin",
  "Content-Type": "application/json",
} as const;

const LOCAL_HEADERS = {
  Host: "127.0.0.1:3456",
} as const;

describe("上衣「线上镜子」端到端集成旅程", () => {
  it("跑通档案录入 -> URL防爬降级截图解析 -> 入橱试穿建议 -> 9:16校准预览缓存 -> 方案保存与导出", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "freestyle-e2e-mirror-"));
    tempDirs.push(dataDir);
    const db = openDatabase(":memory:");
    const assets = createAssetStore(db, dataDir);
    const jobStore = createJobStore(db);
    const providerStore = createProviderStore({
      homeDir: dataDir,
      config: Config.parse({}),
      env: {},
    });

    await providerStore.save({
      id: "deepseek",
      kind: "text",
      label: "DeepSeek",
      baseURL: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "ds-e2e-secret",
      makeDefault: true,
    });
    await providerStore.save({
      id: "google",
      kind: "image",
      label: "Google Gemini（Nano Banana）",
      model: "gemini-2.5-flash-image",
      flavor: "gemini",
      aspectRatio: "9:16",
      apiKey: "gem-e2e-secret",
      makeDefault: true,
    });

    const mockExternalFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("shop.example.com")) {
        return new Response("Forbidden by anti-bot WAF", { status: 403 });
      }
      if (url.endsWith("/chat/completions")) {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        const isFitAdvice = bodyText.includes("专业上衣合身顾问");
        const content = isFitAdvice
          ? JSON.stringify({
              verdict: "recommended",
              recommendedSize: "M",
              summary: "结合胸围 100cm 与肩宽 45cm，推荐 M 码（余量舒适）。",
              riskPoints: {
                chest: "M 码胸围 104cm，余量 4cm 合身得体",
                shoulder: "肩宽 45.5cm 与个人肩线贴合",
                general: [],
              },
              pitfallTips: ["历史同品牌偏小，如需内搭厚衣可酌情选 L 码"],
            })
          : JSON.stringify({
              item: {
                title: "重磅斜纹工装夹克",
                brand: "日常制衣",
                category: "apparel",
                garmentLengthCm: 66,
                garmentChestCm: 104,
                garmentShoulderCm: 45.5,
                sleeveLengthCm: 61,
                fitStyle: "regular",
                fabric: "纯棉斜纹",
                sizeChart: [
                  {
                    label: "M",
                    measurements: { chestCm: 104, garmentLengthCm: 66, shoulderWidthCm: 45.5 },
                  },
                  {
                    label: "L",
                    measurements: { chestCm: 108, garmentLengthCm: 68, shoulderWidthCm: 47 },
                  },
                ],
              },
              confidence: 0.93,
              notes: "尺码表清晰完整",
            });
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    let generateCalls = 0;
    const mockGenerator: ImageGenerator = {
      id: "mock-gemini",
      label: "Mock Nano Banana",
      model: "gemini-2.5-flash-image",
      capabilities: new Set([ImageCap.TextToImage, ImageCap.ReferenceImages, ImageCap.Edit]),
      dataLeavesDevice: true,
      dataClasses: new Set(["photos", "body_metrics"]),
      async generate() {
        generateCalls += 1;
        return [
          { mime: "image/png", base64: Buffer.from("mirror-preview-png").toString("base64") },
        ];
      },
      async submit() {
        return { id: "job-1", adapterId: "mock-gemini" };
      },
      async poll() {
        return { status: "succeeded", images: [] };
      },
    };

    const providerRuntime = createProviderRuntime({
      store: providerStore,
      createImageGenerator: () => mockGenerator,
      createLLMProvider: (provider) =>
        buildLLMProvider(provider, {
          assets,
          createAuditedFetch: (adapter, dataClasses) =>
            createAuditingFetch(db, {
              adapter,
              dataClasses: [...dataClasses],
              baseFetch: mockExternalFetch,
            }),
        }),
    });

    const urlParserFetch = createAuditingFetch(db, {
      adapter: "item-parser-url",
      dataClasses: ["product_images"],
      baseFetch: mockExternalFetch,
    });

    const loaded = loadModules({
      modules: [profile, history, fitAdvisor, preview, recommend, wardrobe, itemParser],
      packs: [apparel, footwear, hair],
      availablePorts: [
        "Repository",
        "ProviderRuntime",
        "JobStore",
        "AssetStore",
        "Fetch",
        "LLMProvider",
      ],
      ports: {
        AssetStore: assets,
        ProviderRuntime: providerRuntime,
        JobStore: jobStore,
        Fetch: urlParserFetch,
        ImageGenerator: mockGenerator,
        LLMProvider: createDynamicLLMProxy(providerRuntime),
      },
      createRepository: (_moduleId, tablePrefix) => createSqliteRepository(db, tablePrefix),
      logger: silentLogger,
    });
    runMigrations(
      db,
      [{ id: "platform", migrations: platformMigrations }, ...loaded.migrations],
      silentLogger,
    );

    const app = createHttpApp({
      registry: loaded.capabilities,
      modules: loaded.modules,
      packs: loaded.packs,
      ctx: loaded.ctx,
      assets,
      settings: providerStore,
      confirmations: createConfirmationIssuer(),
    });

    // 1. 写入身体档案与历史穿着反馈
    await loaded.capabilities.call(
      "profile.update",
      {
        domain: "body",
        data: {
          heightCm: 176,
          weightKg: 72,
          chestCm: 100,
          waistCm: 84,
          hipCm: 98,
          shoulderWidthCm: 45,
        },
      },
      loaded.ctx,
    );
    const oldPurchase = (await loaded.capabilities.call(
      "history.record_purchase",
      { category: "apparel", title: "旧款夹克", brand: "日常制衣", sizeLabel: "M" },
      loaded.ctx,
    )) as { id: string };
    await loaded.capabilities.call(
      "history.record_feedback",
      { purchaseId: oldPurchase.id, brand: "日常制衣", feedback: "偏小" },
      loaded.ctx,
    );

    // 2. URL 解析触发防爬降级 -> 上传尺码表截图走 item.parse_image
    vi.mocked(lookup).mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
    const urlResult = (await loaded.capabilities.call(
      "item.parse_url",
      { url: "https://shop.example.com/jacket-1" },
      loaded.ctx,
    )) as { status: string; reason?: string };
    expect(lookup).toHaveBeenCalledWith("shop.example.com", { all: true });
    expect(urlResult.status).toBe("fallback_required");
    expect(urlResult.reason).toBe("http_403");

    const sizeSheetAsset = await assets.put(new Uint8Array([137, 80, 78, 71]), "image/png");
    const parsedImage = (await loaded.capabilities.call(
      "item.parse_image",
      { assetId: sizeSheetAsset.id, hints: "重点提取胸围与衣长" },
      loaded.ctx,
    )) as {
      status: string;
      item: {
        title: string;
        brand?: string;
        garmentLengthCm: number;
        garmentChestCm: number;
        garmentShoulderCm: number;
        sleeveLengthCm?: number;
        sizeChart: Array<{ label: string; measurements: Record<string, number> }>;
      };
    };
    expect(parsedImage.status).toBe("succeeded");
    expect(parsedImage.item.title).toBe("重磅斜纹工装夹克");

    // 3. 存入后端衣橱 -> fit.recommend + item.advise_fit 获取合身结论
    const upsertedItem = (await loaded.capabilities.call(
      "wardrobe.items.upsert",
      {
        category: "apparel",
        title: parsedImage.item.title,
        brand: parsedImage.item.brand,
        assetId: sizeSheetAsset.id,
        measurements: {
          lengthCm: parsedImage.item.garmentLengthCm,
          chestCm: parsedImage.item.garmentChestCm,
          shoulderWidthCm: parsedImage.item.garmentShoulderCm,
          sleeveLengthCm: parsedImage.item.sleeveLengthCm,
          sizeLabel: "L",
          sizeChart: parsedImage.item.sizeChart,
        },
        tags: ["autumn", "work", "minimal"],
      },
      loaded.ctx,
    )) as { id: string; title: string };
    expect(upsertedItem.id).toBeTruthy();

    const fitAdvice = (await loaded.capabilities.call(
      "fit.recommend",
      {
        category: "apparel",
        offer: {
          kind: "product",
          id: upsertedItem.id,
          category: "apparel",
          title: parsedImage.item.title,
          brand: parsedImage.item.brand,
          sizeChart: { unit: "cm", rows: parsedImage.item.sizeChart },
          images: [],
          attributes: { fit: "regular" },
        },
      },
      loaded.ctx,
    )) as { result: { score: number; pick?: { label: string } } };
    expect(fitAdvice.result.score).toBeGreaterThan(0.8);
    expect(fitAdvice.result.pick?.label).toBe("M");

    const upperAdvice = (await loaded.capabilities.call(
      "item.advise_fit",
      { item: parsedImage.item, selectedSize: "M" },
      loaded.ctx,
    )) as { mode: string; verdict: string; recommendedSize?: string };
    expect(upperAdvice.mode).toBe("llm");
    expect(upperAdvice.verdict).toBe("recommended");
    expect(upperAdvice.recommendedSize).toBe("M");

    // 验证 recommend.offers 优先返回刚存入衣橱的真实单品
    const recResult = (await loaded.capabilities.call(
      "recommend.offers",
      { scene: "apparel", count: 2 },
      loaded.ctx,
    )) as { candidates: Array<{ offer: { id: string }; reasons: string[] }> };
    expect(recResult.candidates[0]?.offer.id).toBe(upsertedItem.id);
    expect(recResult.candidates[0]?.reasons).toContain("来自我的衣橱");

    // 4. 9:16 比例校准 -> preview.estimate -> 签发 confirmToken -> preview.generate -> 缓存命中
    const personAsset = await assets.put(new Uint8Array([1, 2, 3, 4]), "image/png");
    const proportion = calibrateGarmentProportion({
      photo: { imageWidth: 1080, imageHeight: 1920 },
      anchors: { headTopY: 0.08, footBottomY: 0.92, shoulderY: 0.23, hipY: 0.53 },
      body: { heightCm: 176, shoulderCm: 45, chestCm: 100 },
      garment: {
        garmentLengthCm: parsedImage.item.garmentLengthCm,
        garmentShoulderCm: parsedImage.item.garmentShoulderCm,
        garmentChestCm: parsedImage.item.garmentChestCm,
        sleeveLengthCm: parsedImage.item.sleeveLengthCm,
      },
    });
    expect(proportion.mode).toBe("full_body");

    const previewPayload = {
      scene: "apparel" as const,
      subjectAssetId: personAsset.id,
      referenceAssetIds: [sizeSheetAsset.id],
      title: parsedImage.item.title,
      brand: parsedImage.item.brand,
      sizeLabel: "L",
      proportion,
      width: 1080,
      height: 1920,
    };

    const estimate = (await loaded.capabilities.call(
      "preview.estimate",
      previewPayload,
      loaded.ctx,
    )) as { configured: boolean; cacheHit: boolean; resolution: { width: number; height: number } };
    expect(estimate.configured).toBe(true);
    expect(estimate.cacheHit).toBe(false);
    expect(estimate.resolution).toEqual({ width: 1080, height: 1920 });

    const issueRes = await app.request("http://127.0.0.1:3456/api/confirmations", {
      method: "POST",
      headers: { ...LOCAL_HEADERS, ...CONFIRM_HEADERS },
      body: JSON.stringify({ capabilityId: "preview.generate" }),
    });
    expect(issueRes.status).toBe(201);
    const { token: token1 } = (await issueRes.json()) as { token: string };

    const genRes1 = await app.request("http://127.0.0.1:3456/api/capabilities/preview.generate", {
      method: "POST",
      headers: { ...LOCAL_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify({ ...previewPayload, confirmToken: token1 }),
    });
    expect(genRes1.status).toBe(200);
    const gen1 = (await genRes1.json()) as { status: string; assetId: string; cached?: boolean };
    expect(gen1.status).toBe("succeeded");
    expect(gen1.cached).toBe(false);
    expect(generateCalls).toBe(1);

    const issueRes2 = await app.request("http://127.0.0.1:3456/api/confirmations", {
      method: "POST",
      headers: { ...LOCAL_HEADERS, ...CONFIRM_HEADERS },
      body: JSON.stringify({ capabilityId: "preview.generate" }),
    });
    const { token: token2 } = (await issueRes2.json()) as { token: string };

    const genRes2 = await app.request("http://127.0.0.1:3456/api/capabilities/preview.generate", {
      method: "POST",
      headers: { ...LOCAL_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify({ ...previewPayload, confirmToken: token2 }),
    });
    const gen2 = (await genRes2.json()) as { status: string; assetId: string; cached?: boolean };
    expect(gen2.status).toBe("succeeded");
    expect(gen2.cached).toBe(true);
    expect(gen2.assetId).toBe(gen1.assetId);
    expect(generateCalls).toBe(1);

    // 5. 保存线上镜子方案 & 验证 exportData 与出网审计日志
    const savedOutfit = (await loaded.capabilities.call(
      "wardrobe.outfits.upsert",
      {
        name: "秋日通勤线上镜子方案",
        scene: "mirror",
        personAssetId: personAsset.id,
        calibration: { personHeightCm: 176, shoulderWidthCm: 45 },
        layers: [
          {
            itemId: upsertedItem.id,
            x: proportion.anchor.centerX,
            y: proportion.anchor.topY,
            widthRatio: proportion.overlayWidthRatio,
            heightRatio: proportion.overlayHeightRatio,
          },
        ],
        previewAssetId: gen1.assetId,
      },
      loaded.ctx,
    )) as { id: string; previewAssetId?: string };
    expect(savedOutfit.previewAssetId).toBe(gen1.assetId);

    const auditRows = db.prepare("SELECT adapter, action, detail FROM audit_log").all() as Array<{
      adapter: string;
      action: string;
      detail: string;
    }>;
    expect(auditRows.some((row) => row.adapter === "item-parser-url")).toBe(true);
    expect(auditRows.some((row) => row.adapter === "deepseek")).toBe(true);

    const exportDir = join(dataDir, "e2e-export");
    const exported = await exportData(db, dataDir, exportDir);
    expect(exported.tables).toEqual(
      expect.arrayContaining([
        "profile_domains",
        "history_purchases",
        "history_feedback",
        "wardrobe_items",
        "wardrobe_outfits",
        "preview_cache",
        "audit_log",
      ]),
    );
    expect(exported.tableRows.wardrobe_items).toBe(1);
    expect(exported.tableRows.wardrobe_outfits).toBe(1);
    expect(exported.tableRows.preview_cache).toBe(1);
    expect(exported.assetsCopied).toBeGreaterThanOrEqual(3);

    const exportedJson = JSON.parse(await readFile(join(exportDir, "export.json"), "utf8")) as {
      tables: { wardrobe_outfits: Array<{ id: string }> };
    };
    expect(exportedJson.tables.wardrobe_outfits[0]?.id).toBe(savedOutfit.id);

    db.close();
  });
});
