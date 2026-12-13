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
import { describe, expect, it } from "vitest";
import itemParser from "../src/index";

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
});
