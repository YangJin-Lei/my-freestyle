import "./offline-dns";
import { createHash } from "node:crypto";
import type {
  AnyCapability,
  AssetInfo,
  AssetStore,
  Ctx,
  FitAdvice,
  HistoryView,
  HttpClient,
  HttpRequest,
  LLMMessage,
  LLMProvider,
  ModuleRegistrar,
  PackRegistry,
  PortRegistry,
  ProfileView,
  Repository,
} from "@freestyle/core";
import { describe, expect, it, vi } from "vitest";
import itemParser, { buildStableUserPrefix, canonicalJsonStringify } from "../src/index";

function memoryAssetStore(): AssetStore & {
  seed: (id: string, bytes: Uint8Array, mime: string) => void;
} {
  const items = new Map<string, { info: AssetInfo; bytes: Uint8Array }>();
  return {
    seed(id, bytes, mime) {
      items.set(id, {
        info: {
          id,
          mime,
          bytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          createdAt: new Date().toISOString(),
          url: `/api/assets/${id}`,
        },
        bytes,
      });
    },
    async put(bytes, mime) {
      const id = `asset-${items.size + 1}`;
      const info: AssetInfo = {
        id,
        mime,
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        createdAt: new Date().toISOString(),
        url: `/api/assets/${id}`,
      };
      items.set(id, { info, bytes });
      return info;
    },
    async get(id) {
      return items.get(id);
    },
  };
}

function setupModule(options: {
  readonly http?: HttpClient;
  readonly fetchImpl?: typeof fetch;
  readonly llm?: LLMProvider;
  readonly assets?: AssetStore;
  readonly profile?: ProfileView;
  readonly history?: HistoryView;
  readonly fitAdvice?: FitAdvice;
}) {
  const capabilities = new Map<string, AnyCapability>();
  const portsMap = new Map<string, unknown>();
  if (options.http) {
    portsMap.set("HttpClient", options.http);
  }
  if (options.fetchImpl) {
    portsMap.set("Fetch", options.fetchImpl);
  }
  if (options.llm) {
    portsMap.set("LLMProvider", options.llm);
  }
  if (options.assets) {
    portsMap.set("AssetStore", options.assets);
  }

  const ports: PortRegistry = {
    get: <T>(name: string) => portsMap.get(name) as T | undefined,
  };
  const registrar: ModuleRegistrar = {
    repository: {} as Repository,
    packs: {} as PackRegistry,
    ports,
    capability(cap) {
      capabilities.set(cap.id, cap);
    },
    on() {},
    scorer() {},
    filter() {},
  };

  itemParser.register(registrar);

  const ctx: Ctx = {
    async call(id) {
      if (id === "profile.get") {
        return options.profile ?? {};
      }
      if (id === "history.list") {
        return options.history ?? { purchases: [], feedback: [] };
      }
      if (id === "fit.recommend") {
        return (
          options.fitAdvice ?? {
            category: "apparel",
            offerId: "test",
            generatedAt: "2026-12-13T00:00:00.000Z",
            result: {
              score: 0.82,
              confidence: 0.75,
              pick: { kind: "size", label: "L", value: "L" },
              reasons: [],
            },
          }
        );
      }
      throw new Error(`unknown_capability:${id}`);
    },
    emit() {},
    now: () => new Date("2026-12-13T12:00:00.000Z"),
  };

  async function call<T = unknown>(id: string, rawInput: unknown): Promise<T> {
    const cap = capabilities.get(id);
    if (!cap) {
      throw new Error(`missing_capability:${id}`);
    }
    const parsedInput = cap.input.parse(rawInput);
    const out = await cap.handler(parsedInput, ctx);
    return cap.output.parse(out) as T;
  }

  return { call, capabilities };
}

describe("module-item-parser: item.parse_url", () => {
  it("正常抓取商品 HTML，提取 og 信息、尺码表片段并由 LLM 增强结构化参数", async () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="高支纯棉宽松衬衫" />
          <meta property="og:image" content="https://cdn.example.com/shirt.jpg" />
        </head>
        <body>
          <h1>高支纯棉宽松衬衫</h1>
          <table>
            <tr><th>尺码</th><th>衣长</th><th>胸围</th><th>肩宽</th><th>袖长</th></tr>
            <tr><td>M</td><td>70</td><td>114</td><td>48</td><td>61</td></tr>
            <tr><td>L</td><td>72</td><td>118</td><td>50</td><td>62</td></tr>
          </table>
        </body>
      </html>
    `;
    const reqs: HttpRequest[] = [];
    const http: HttpClient = {
      async request(req) {
        reqs.push(req);
        return { status: 200, headers: { "content-type": "text/html" }, body: html };
      },
    };
    const llm: LLMProvider = {
      id: "mock-llm",
      dataLeavesDevice: true,
      async complete() {
        return JSON.stringify({
          title: "高支纯棉宽松衬衫",
          brand: "SampleStudio",
          category: "apparel",
          garmentLengthCm: 70,
          garmentChestCm: 114,
          garmentShoulderCm: 48,
          sleeveLengthCm: 61,
          fitStyle: "regular",
          fabric: "100% 棉",
          sizeChart: [
            {
              label: "M",
              measurements: { chestCm: 114, garmentLengthCm: 70, shoulderWidthCm: 48 },
            },
            {
              label: "L",
              measurements: { chestCm: 118, garmentLengthCm: 72, shoulderWidthCm: 50 },
            },
          ],
        });
      },
    };

    const { call } = setupModule({ http, llm });
    const res = await call<{
      status: string;
      sourceMode: string;
      item: {
        title?: string;
        brand?: string;
        imageUrl?: string;
        sizeChart: Array<{ label: string }>;
      };
      sizeTableSnippet?: string;
    }>("item.parse_url", { url: "https://shop.example.com/item/123" });

    expect(reqs).toHaveLength(1);
    expect(res.status).toBe("succeeded");
    expect(res.sourceMode).toBe("llm_enhanced");
    expect(res.item.title).toBe("高支纯棉宽松衬衫");
    expect(res.item.brand).toBe("SampleStudio");
    expect(res.item.imageUrl).toBe("https://cdn.example.com/shirt.jpg");
    expect(res.item.sizeChart).toHaveLength(2);
    expect(res.sizeTableSnippet).toContain("M | 70 | 114");
  });

  it("拦截 SSRF 内网、回环及云元数据地址，绝不发起网络请求", async () => {
    let called = 0;
    const http: HttpClient = {
      async request() {
        called += 1;
        return { status: 200, headers: {}, body: "" };
      },
    };
    const { call } = setupModule({ http });

    for (const dangerousUrl of [
      "http://127.0.0.1:3456/secret",
      "http://localhost/admin",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/internal",
      "http://192.168.1.1/",
      "http://[::1]:8080/",
      "file:///etc/passwd",
    ]) {
      const res = await call<{ status: string; reason?: string }>("item.parse_url", {
        url: dangerousUrl,
      });
      expect(res.status).toBe("fallback_required");
      expect(res.reason).toMatch(/^ssrf_/);
    }
    expect(called).toBe(0);
  });

  it("目标站防爬 403 / 超时 / 人机验证页优雅降级返回 fallback_required", async () => {
    const http403: HttpClient = {
      async request() {
        return { status: 403, headers: {}, body: "Access Denied" };
      },
    };
    const mod403 = setupModule({ http: http403 });
    const res403 = await mod403.call<{ status: string; reason?: string; fallbackHint?: string }>(
      "item.parse_url",
      { url: "https://mall.example.com/p/1" },
    );
    expect(res403.status).toBe("fallback_required");
    expect(res403.reason).toBe("http_403");
    expect(res403.fallbackHint).toContain("item.parse_image");

    const slowHttp: HttpClient = {
      async request() {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return { status: 200, headers: {}, body: "<html></html>" };
      },
    };
    const modTimeout = setupModule({ http: slowHttp });
    const resTimeout = await modTimeout.call<{ status: string; reason?: string }>(
      "item.parse_url",
      { url: "https://slow.example.com/p/1", timeoutMs: 500 },
    );
    expect(resTimeout.status).toBe("fallback_required");
    expect(resTimeout.reason).toBe("timeout");

    const challengeFetch = (async () =>
      new Response(
        "<html><head><title>Just a moment...</title></head><body>Verify you are human</body></html>",
        { status: 200, headers: { "content-type": "text/html" } },
      )) as unknown as typeof fetch;
    const modChallenge = setupModule({ fetchImpl: challengeFetch });
    const resChallenge = await modChallenge.call<{ status: string; reason?: string }>(
      "item.parse_url",
      { url: "https://cf.example.com/p/1" },
    );
    expect(resChallenge.status).toBe("fallback_required");
    expect(resChallenge.reason).toBe("anti_bot_challenge");
  });
});

describe("module-item-parser: item.parse_image", () => {
  it("从 AssetStore 读取截图并调用多模态 LLM 提取结构化尺码表，缺失字段显式留空", async () => {
    const assets = memoryAssetStore();
    assets.seed("chart-1", Uint8Array.from([137, 80, 78, 71]), "image/png");

    let capturedOptions: Record<string, unknown> | undefined;
    const llm: LLMProvider = {
      id: "vision-llm",
      dataLeavesDevice: true,
      async complete(_messages: readonly LLMMessage[], opts?: { temperature?: number }) {
        capturedOptions = opts as Record<string, unknown>;
        return [
          "```json",
          JSON.stringify({
            item: {
              title: "重磅廓形卫衣",
              brand: null,
              category: "apparel",
              garmentLengthCm: 71,
              garmentChestCm: 122,
              garmentShoulderCm: null,
              sleeveLengthCm: null,
              fitStyle: "oversized",
              fabric: "420g 纯棉毛圈",
              sizeChart: [
                { label: "M", measurements: { chestCm: 118, garmentLengthCm: 69 } },
                { label: "L", measurements: { chestCm: 122, garmentLengthCm: 71 } },
              ],
            },
            confidence: 0.88,
            notes: "肩宽与袖长在截图中被遮挡",
          }),
          "```",
        ].join("\n");
      },
    };

    const { call } = setupModule({ assets, llm });
    const res = await call<{
      status: string;
      confidence: number;
      missingFields: string[];
      item?: {
        title?: string;
        brand?: string;
        garmentShoulderCm?: number;
        sizeChart: Array<{ label: string }>;
      };
    }>("item.parse_image", { assetId: "chart-1", hints: "重点识别胸围与衣长" });

    expect(res.status).toBe("succeeded");
    expect(res.confidence).toBe(0.88);
    expect(res.item?.title).toBe("重磅廓形卫衣");
    expect(res.item?.brand).toBeUndefined();
    expect(res.item?.garmentShoulderCm).toBeUndefined();
    expect(res.item?.sizeChart).toHaveLength(2);
    expect(res.missingFields).toEqual(["brand", "garmentShoulderCm", "sleeveLengthCm"]);
    expect(Array.isArray(capturedOptions?.images)).toBe(true);
    const images = (capturedOptions?.images ?? []) as string[];
    expect(String(images[0])).toMatch(/^data:image\/png;base64,/);
  });
});

describe("module-item-parser: item.advise_fit", () => {
  const sampleItem = {
    title: "基础修身牛津纺衬衫",
    brand: "AcmeWear",
    category: "apparel",
    fitStyle: "slim" as const,
    garmentLengthCm: 72,
    garmentChestCm: 106,
    garmentShoulderCm: 46,
    sizeChart: [
      {
        label: "L",
        measurements: { chestCm: 106, shoulderWidthCm: 46, garmentLengthCm: 72 },
      },
    ],
  };

  const sampleProfile: ProfileView = {
    body: { heightCm: 175, weightKg: 70, chestCm: 104, shoulderWidthCm: 47 },
  };

  const sampleHistory: HistoryView = {
    purchases: [
      {
        id: "p-1",
        offerId: "o-1",
        category: "apparel",
        title: "牛津衬衫",
        brand: "AcmeWear",
        purchasedAt: "2026-10-01T00:00:00.000Z",
        sizeLabel: "L",
        source: "manual",
      },
    ],
    feedback: [
      {
        id: "f-1",
        purchaseId: "p-1",
        category: "apparel",
        offerId: "o-1",
        brand: "AcmeWear",
        feedback: "偏小",
        recordedAt: "2026-10-05T00:00:00.000Z",
      },
    ],
  };

  const sampleFitAdvice: FitAdvice = {
    category: "apparel",
    offerId: "parsed-upper-item",
    generatedAt: "2026-12-13T12:00:00.000Z",
    result: {
      score: 0.62,
      confidence: 0.75,
      pick: { kind: "size", label: "L", value: "L" },
      reasons: [{ code: "apparel.size_match", message: "建议 L 码，基于 2 项尺寸余量" }],
    },
  };

  it("未配置 LLM 时自动降级为纯规则结构化合身建议", async () => {
    const { call } = setupModule({
      profile: sampleProfile,
      history: sampleHistory,
      fitAdvice: sampleFitAdvice,
    });

    const res = await call<{
      mode: string;
      verdict: string;
      recommendedSize?: string;
      summary: string;
      riskPoints: { chest?: string; shoulder?: string; length?: string };
      pitfallTips: string[];
    }>("item.advise_fit", { item: sampleItem });

    expect(res.mode).toBe("rule_fallback");
    expect(res.verdict).toBe("not_recommended");
    expect(res.recommendedSize).toBe("L");
    expect(res.riskPoints.chest).toContain("胸围余量仅 2.0 cm");
    expect(res.riskPoints.shoulder).toContain("肩宽差 -1.0 cm");
    expect(res.riskPoints.length).toContain("衣长 72 cm");
    expect(res.pitfallTips.some((tip) => tip.includes("偏小"))).toBe(true);
  });

  it("配置 LLM 时结合身体数据、历史反馈与确定性结果生成人话建议", async () => {
    const llm: LLMProvider = {
      id: "mock-llm",
      dataLeavesDevice: true,
      async complete() {
        return JSON.stringify({
          verdict: "caution",
          recommendedSize: "XL",
          summary: "L 码胸围仅余 2cm 且同品牌历史反馈偏小，建议直接拍大一码选 XL。",
          riskPoints: {
            chest: "L 码胸围 106cm 紧贴 104cm 实测胸围，扣上扣子会有紧绷感。",
            shoulder: "L 码肩宽 46cm 略窄于您的 47cm 肩宽。",
            length: "衣长 72cm 适配 175cm 身高。",
            general: [],
          },
          pitfallTips: ["您此前购买 AcmeWear 上衣曾反馈偏小，务必核对 XL 码实测胸围。"],
        });
      },
    };

    const { call } = setupModule({
      llm,
      profile: sampleProfile,
      history: sampleHistory,
      fitAdvice: sampleFitAdvice,
    });

    const res = await call<{
      mode: string;
      verdict: string;
      recommendedSize?: string;
      summary: string;
      pitfallTips: string[];
    }>("item.advise_fit", { item: sampleItem });

    expect(res.mode).toBe("llm");
    expect(res.verdict).toBe("caution");
    expect(res.recommendedSize).toBe("XL");
    expect(res.summary).toContain("XL");
    expect(res.pitfallTips[0]).toContain("AcmeWear");
  });

  it("前缀不变性：键乱序与 updatedAt 抖动保持前缀字节级相等，Append-Only 追加严格保持 startsWith，且透传 cacheTelemetry", async () => {
    const profileA = {
      body: { heightCm: 175, weightKg: 70, chestCm: 104, shoulderWidthCm: 47 },
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as unknown as ProfileView;

    // 刻意打乱属性键顺序并变更 updatedAt、加入空值噪声
    const profileB = {
      updatedAt: "2026-12-13T21:00:00.000Z",
      body: {
        shoulderWidthCm: 47,
        chestCm: 104.0,
        weightKg: 70,
        heightCm: 175,
        waistCm: undefined,
      },
    } as unknown as ProfileView;

    const historyA: HistoryView = {
      purchases: [
        {
          id: "p-2",
          offerId: "o-2",
          category: "apparel",
          title: "法兰绒格子衬衫",
          brand: "BrandB",
          purchasedAt: "2026-11-01T00:00:00.000Z",
          sizeLabel: "L",
          source: "manual",
        },
        {
          id: "p-1",
          offerId: "o-1",
          category: "apparel",
          title: "牛津衬衫",
          brand: "AcmeWear",
          purchasedAt: "2026-10-01T00:00:00.000Z",
          sizeLabel: "L",
          source: "manual",
        },
      ],
      feedback: [
        {
          id: "f-1",
          purchaseId: "p-1",
          category: "apparel",
          offerId: "o-1",
          brand: "AcmeWear",
          feedback: "偏小",
          recordedAt: "2026-10-05T00:00:00.000Z",
        },
      ],
    };

    const historyB: HistoryView = {
      purchases: [
        {
          source: "manual",
          sizeLabel: "L",
          purchasedAt: "2026-10-01T00:00:00.000Z",
          brand: "AcmeWear",
          title: "牛津衬衫",
          category: "apparel",
          offerId: "o-1",
          id: "p-1",
          updatedAt: "2026-12-13T21:00:00.000Z",
        } as unknown as HistoryView["purchases"][number],
        {
          id: "p-2",
          offerId: "o-2",
          category: "apparel",
          title: "法兰绒格子衬衫",
          brand: "BrandB",
          purchasedAt: "2026-11-01T00:00:00.000Z",
          sizeLabel: "L",
          source: "manual",
        },
      ],
      feedback: historyA.feedback,
    };

    expect(canonicalJsonStringify({ b: 2, a: 1, c: undefined, d: "" })).toBe('{"a":1,"b":2}');
    const prefixA = buildStableUserPrefix(profileA, historyA);
    const prefixB = buildStableUserPrefix(profileB, historyB);
    expect(prefixA.systemPrompt).toBe(prefixB.systemPrompt);
    expect(prefixA.userContextMessage).toBe(prefixB.userContextMessage);
    expect(prefixA.prefixHash).toBe(prefixB.prefixHash);

    // Append-Only：新增第 3 条购买记录，原有前缀保持为严格前缀（startsWith）
    const historyAppended: HistoryView = {
      ...historyA,
      purchases: [
        ...historyA.purchases,
        {
          id: "p-3",
          offerId: "o-3",
          category: "apparel",
          title: "美利奴羊毛衫",
          brand: "BrandC",
          purchasedAt: "2026-12-10T00:00:00.000Z",
          sizeLabel: "L",
          source: "manual",
        },
      ],
    };
    const prefixAppended = buildStableUserPrefix(profileA, historyAppended);
    expect(prefixAppended.userContextMessage.startsWith(prefixA.userContextMessage)).toBe(true);

    // 连续评估两件不同上衣，验证三段式消息前缀字节相等、promptCacheKey 稳定且透出 cacheTelemetry
    const seenCalls: Array<{
      messages: readonly LLMMessage[];
      options?: {
        promptCacheKey?: string;
        enablePromptCacheKey?: boolean;
        onUsage?: (usage: {
          promptTokens: number;
          completionTokens: number;
          totalTokens: number;
          cachedPromptTokens: number;
          uncachedPromptTokens: number;
          cacheHitRate: number;
        }) => void;
      };
    }> = [];
    let callCount = 0;
    const telemetrySpyLlm: LLMProvider = {
      id: "spy-llm",
      dataLeavesDevice: true,
      async complete(messages, options) {
        callCount += 1;
        const typedOpts = options as (typeof seenCalls)[number]["options"];
        seenCalls.push({ messages, options: typedOpts });
        typedOpts?.onUsage?.({
          promptTokens: 400,
          completionTokens: 60,
          totalTokens: 460,
          cachedPromptTokens: callCount === 1 ? 0 : 320,
          uncachedPromptTokens: callCount === 1 ? 400 : 80,
          cacheHitRate: callCount === 1 ? 0 : 0.8,
        });
        return JSON.stringify({
          verdict: "recommended",
          recommendedSize: "L",
          summary: "尺码合适",
          riskPoints: { general: [] },
          pitfallTips: ["注意洗水标"],
        });
      },
    };

    const mod1 = setupModule({
      llm: telemetrySpyLlm,
      profile: profileA,
      history: historyA,
      fitAdvice: sampleFitAdvice,
    });
    const mod2 = setupModule({
      llm: telemetrySpyLlm,
      profile: profileB,
      history: historyB,
      fitAdvice: sampleFitAdvice,
    });

    const res1 = await mod1.call<{
      cacheTelemetry?: {
        prefixHash: string;
        promptCacheKey?: string;
        promptTokens?: number;
        cachedPromptTokens?: number;
        cacheHitRate?: number;
      };
    }>("item.advise_fit", {
      item: sampleItem,
      enablePromptCacheKey: true,
    });
    const res2 = await mod2.call<{
      cacheTelemetry?: {
        prefixHash: string;
        promptCacheKey?: string;
        promptTokens?: number;
        cachedPromptTokens?: number;
        cacheHitRate?: number;
      };
    }>("item.advise_fit", {
      item: {
        ...sampleItem,
        title: "完全不同的重磅连帽卫衣",
        brand: "OtherBrand",
        garmentChestCm: 124,
      },
      enablePromptCacheKey: true,
    });

    expect(seenCalls).toHaveLength(2);
    expect(seenCalls[0]?.messages).toHaveLength(3);
    expect(seenCalls[1]?.messages).toHaveLength(3);
    // System + 第二段稳定用户前缀 100% 字节相等
    expect(seenCalls[0]?.messages[0]).toEqual(seenCalls[1]?.messages[0]);
    expect(seenCalls[0]?.messages[1]).toEqual(seenCalls[1]?.messages[1]);
    // 第三段动态后缀随商品不同而变化
    expect(seenCalls[0]?.messages[2]).not.toEqual(seenCalls[1]?.messages[2]);
    expect(seenCalls[0]?.options?.promptCacheKey).toBe(seenCalls[1]?.options?.promptCacheKey);

    expect(res1.cacheTelemetry?.prefixHash).toBe(res2.cacheTelemetry?.prefixHash);
    expect(res1.cacheTelemetry?.cachedPromptTokens).toBe(0);
    expect(res2.cacheTelemetry?.promptTokens).toBe(400);
    expect(res2.cacheTelemetry?.cachedPromptTokens).toBe(320);
    expect(res2.cacheTelemetry?.cacheHitRate).toBe(0.8);
  });
});
describe("商品链接分级与双图接管", () => {
  const url = "https://m.tb.cn/abc";
  function page(body: string) {
    return setupModule({ fetchImpl: async () => new Response(body) }).call("item.parse_url", {
      url,
    });
  }
  it("逐跳展开短链并按 OG、Product、内嵌 JSON 优先级合并厘米表", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(`
   <meta property="og:title" content="外套"><meta property="product:price:amount" content="99">
   <script type="application/ld+json">{"@graph":[{"@type":"Product","name":"忽略","image":["/coat.jpg"],"offers":{"price":120}}]}</script>
   <script id="__NEXT_DATA__">{"props":{"pageProps":{"product":{"image":"other.jpg","vendor":"ACME"}}}}</script>
   <table><tr><th>尺码</th><th>袖长(cm)</th><th>胸围</th><th>肩宽</th><th>衣长</th></tr><tr><td>M</td><td>60</td><td>112</td><td>48</td><td>68</td></tr></table>`),
    );
    for (let i = 0; i < 5; i++)
      fetchImpl.mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: i === 0 ? "https://item.jd.com/product" : `/product/${i}` },
        }),
      );
    expect(await setupModule({ fetchImpl }).call("item.parse_url", { url })).toMatchObject({
      platformHint: "jd",
      parseStatus: "parsed",
      item: {
        title: "外套",
        price: 99,
        brand: "ACME",
        imageUrl: "https://item.jd.com/coat.jpg",
        sizeChart: [
          {
            label: "M",
            measurements: {
              garmentLengthCm: 68,
              sleeveLengthCm: 60,
              chestCm: 112,
              shoulderWidthCm: 48,
            },
          },
        ],
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });
  it.each([
    "http://[::ffff:7f00:1]/",
    "http://169.254.169.254/",
    "https://private.example.com/",
    "http://0x7f000001/",
  ])("拦截重定向中的保留地址 %s", async (location) => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 307, headers: { location } }));
    expect(await setupModule({ fetchImpl }).call("item.parse_url", { url })).toMatchObject({
      blockReason: "unsupported_url",
      reason: "ssrf_blocked",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("限制跳转和流式正文大小", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "/loop" } }),
    );
    expect(await setupModule({ fetchImpl }).call("item.parse_url", { url })).toMatchObject({
      reason: "too_many_redirects",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(await page("a".repeat(530000))).toMatchObject({ reason: "response_too_large" });
  });
  it.each([
    ["请先登录", "login_wall"],
    ["请拖动滑块验证", "captcha"],
    ["<div id='app'></div><script src='app.js'></script>", "js_rendered"],
  ])("识别 %s", async (body, blockReason) => {
    expect(await page(body)).toMatchObject({
      blockReason,
      platformHint: "taobao",
      parseStatus: "blocked_needs_fallback",
      recommendedFallback: "paste_images",
    });
  });
  it.each([
    '{"product":{"title":"Tee","images":[{"src":"/t.jpg"}]}}',
    '<script>meta.product = {"title":"Tee","featured_image":"/t.jpg"};</script>',
  ])("缺表时保留 Shopify 商品信息 %s", async (body) => {
    expect(await page(body)).toMatchObject({
      parseStatus: "partial",
      blockReason: "no_size_chart",
      recommendedFallback: "paste_images",
      item: { title: "Tee", imageUrl: "https://m.tb.cn/t.jpg" },
    });
  });
  it("未配置视觉服务保留素材，双图识别严格校验模型输出", async () => {
    const assets = memoryAssetStore();
    for (const id of ["tee", "chart"]) assets.seed(id, new Uint8Array([1]), "image/png");
    const input = { garmentAssetId: "tee", sizeChartAssetId: "chart" };
    const id = "item.parseGarmentImages";
    expect(await setupModule({ assets }).call(id, input)).toEqual({
      ocrStatus: "vlm_unconfigured",
      fallbackAction: "manual_fill",
    });
    expect(await assets.get("chart")).toBeDefined();
    const complete = vi
      .fn()
      .mockResolvedValueOnce('{"sizeRows":[{"size":"M","shoulderCm":46}]}')
      .mockResolvedValueOnce('{"sizeRows":[{"size":"M","extra":1}]}');
    const { call } = setupModule({
      assets,
      llm: { id: "vision", dataLeavesDevice: true, complete },
    });
    expect(await call(id, input)).toEqual({
      ocrStatus: "parsed",
      sizeRows: [{ size: "M", shoulderCm: 46 }],
    });
    expect(complete.mock.calls[0]?.[1].images).toHaveLength(2);
    expect(await call(id, input)).toEqual({
      ocrStatus: "unreadable",
      fallbackAction: "manual_fill",
    });
  });
});
it("Shopify 商品页仅补查一次同源 .json，保留原页标题，不重试受限平台", async () => {
  const fetchImpl = vi
    .fn(async () =>
      Response.json({
        product: {
          title: "Other",
          image: { src: "//cdn.shopify.com/x.png" },
          variants: [{ price: "19.50" }],
        },
      }),
    )
    .mockResolvedValueOnce(new Response('<meta property="og:title" content="T-shirt">'));
  const { call } = setupModule({ fetchImpl });
  expect(
    await call("item.parse_url", { url: "https://test.myshopify.com/products/shirt?ref=1" }),
  ).toMatchObject({
    platformHint: "shopify",
    parseStatus: "partial",
    item: { title: "T-shirt", imageUrl: "https://cdn.shopify.com/x.png", price: 19.5 },
  });
  expect(fetchImpl).toHaveBeenNthCalledWith(
    2,
    "https://test.myshopify.com/products/shirt.json",
    expect.objectContaining({ redirect: "manual" }),
  );
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it("不自动重试受限商品页", async () => {
  const fetchImpl = vi.fn(async () => new Response("<title>登录 - 淘宝</title>"));
  expect(
    await setupModule({ fetchImpl }).call("item.parse_url", {
      url: "https://item.taobao.com/item.htm?id=1",
    }),
  ).toMatchObject({ parseStatus: "blocked_needs_fallback", blockReason: "login_wall" });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
