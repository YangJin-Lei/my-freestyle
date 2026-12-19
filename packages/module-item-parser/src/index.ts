import {
  type AssetStore,
  defineCapability,
  defineModule,
  type FitAdvice,
  type HistoryView,
  type HttpClient,
  type LLMProvider,
  ModuleManifest,
  type Offer,
  type ProfileView,
  z,
} from "@freestyle/sdk";
import rawManifest from "../manifest.json";
import { generateUpperFitAdvice } from "./advisor";
import { canonicalJsonStringify } from "./cache-discipline";
import {
  AdviseFitInput,
  AdviseFitOutput,
  computeMissingFields,
  ParsedUpperItem,
  ParseImageInput,
  ParseImageOutput,
  ParseUrlInput,
  ParseUrlOutput,
} from "./contracts";
import { garmentImagesCapability } from "./garment-images";
import { extractHtmlSummary } from "./html";
import { parseLlmJson } from "./json-extract";
import { platformHint, structuredProduct } from "./product";
import { DEFAULT_URL_TIMEOUT_MS, fetchHtmlSafely } from "./ssrf";

export {
  ADVISE_FIT_SYSTEM_PROMPT,
  buildStableUserPrefix,
  canonicalJsonStringify,
  type StableUserPrefix,
} from "./cache-discipline";

const PARSE_URL_SYSTEM_PROMPT =
  "你是上衣商品参数提取助手。请从网页摘要中提取结构化上衣 JSON：" +
  '{"title":"...","brand":"...","category":"apparel","garmentLengthCm":68,"garmentChestCm":112,"garmentShoulderCm":48,"sleeveLengthCm":61,"fitStyle":"slim|regular|oversized","fabric":"...","sizeChart":[{"label":"M","measurements":{"chestCm":112,"garmentLengthCm":68,"shoulderWidthCm":48,"sleeveLengthCm":61}}]}。' +
  "未知字段填 null 或省略，禁止臆测数值。";

const PARSE_IMAGE_SYSTEM_PROMPT =
  "你是上衣商品图与尺码表截图结构化解析助手。请严格提取图中可见信息并输出 JSON：" +
  '{"item":{"title":null,"brand":null,"category":"apparel","garmentLengthCm":null,"garmentChestCm":null,"garmentShoulderCm":null,"sleeveLengthCm":null,"fitStyle":null,"fabric":null,"sizeChart":[{"label":"M","measurements":{"chestCm":110,"garmentLengthCm":68,"shoulderWidthCm":47,"sleeveLengthCm":61}}]},"confidence":0.85,"notes":"可补充说明"}。' +
  "图中看不清或未出现的字段必须填 null，禁止编造。";

const PARSE_IMAGE_USER_PREFIX = "请提取这张上衣商品/尺码表图片中的结构化参数与尺码表。";

const manifest = ModuleManifest.parse(rawManifest);

interface ProviderRuntimeLike {
  llm?: () => LLMProvider | undefined;
}

interface MultimodalCompletionOptions {
  temperature?: number;
  responseFormat?: "text" | "json_object";
  images?: readonly string[];
}

const LlmUrlItemSchema = ParsedUpperItem;

const LlmImageItemSchema = z.object({
  item: ParsedUpperItem,
  confidence: z.number().min(0).max(1).default(0.7),
  notes: z.preprocess(
    (v) => (v === null || (typeof v === "string" && !v.trim()) ? undefined : v),
    z.string().trim().optional(),
  ),
});

function mergeUrlItem(
  base: ParsedUpperItem,
  enhanced: ParsedUpperItem | undefined,
): ParsedUpperItem {
  if (!enhanced) {
    return base;
  }
  return {
    title: base.title ?? enhanced.title,
    price: base.price,
    brand: base.brand ?? enhanced.brand,
    category: enhanced.category || base.category,
    imageUrl: base.imageUrl,
    garmentLengthCm: enhanced.garmentLengthCm ?? base.garmentLengthCm,
    garmentChestCm: enhanced.garmentChestCm ?? base.garmentChestCm,
    garmentShoulderCm: enhanced.garmentShoulderCm ?? base.garmentShoulderCm,
    sleeveLengthCm: enhanced.sleeveLengthCm ?? base.sleeveLengthCm,
    fitStyle: enhanced.fitStyle ?? base.fitStyle,
    fabric: enhanced.fabric ?? base.fabric,
    sizeChart: base.sizeChart.length ? base.sizeChart : enhanced.sizeChart,
  };
}

function sanitizeParserError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw
    .replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, "[IMAGE_DATA]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  return cleaned.length > 220 ? `${cleaned.slice(0, 220)}...` : cleaned;
}

export default defineModule({
  manifest,
  register(registrar) {
    const assets = registrar.ports.get<AssetStore>("AssetStore");
    const http = registrar.ports.get<HttpClient>("HttpClient");
    const fetchImpl = registrar.ports.get<typeof fetch>("Fetch");
    const fixedLlm = registrar.ports.get<LLMProvider>("LLMProvider");
    const runtime = registrar.ports.get<ProviderRuntimeLike>("ProviderRuntime");
    const currentLlm = (): LLMProvider | undefined => (runtime?.llm ? runtime.llm() : fixedLlm);

    registrar.capability(garmentImagesCapability(assets, currentLlm));
    registrar.capability(
      defineCapability({
        id: "item.parse_url",
        risk: "read",
        input: ParseUrlInput,
        output: ParseUrlOutput,
        handler: async (input) => {
          const started = Date.now();
          const fetched = await fetchHtmlSafely({
            rawUrl: input.url,
            http,
            fetchImpl,
            timeoutMs: input.timeoutMs,
            maxBytes: input.maxBytes,
          });

          const url = fetched.ok ? fetched.finalUrl : input.url;
          const platform =
            platformHint(url) ??
            platformHint(input.url) ??
            (fetched.ok && /cdn\.shopify\.com|Shopify\.shop/i.test(fetched.html)
              ? "shopify"
              : undefined);
          function blocked(
            blockReason: NonNullable<ParseUrlOutput["blockReason"]>,
            reason: string,
            message: string,
          ): ParseUrlOutput {
            return {
              status: "fallback_required",
              parseStatus: "blocked_needs_fallback",
              blockReason,
              platformHint: platform,
              recommendedFallback: "paste_images",
              url,
              sourceMode: "fallback",
              missingFields: [],
              reason,
              message,
              fallbackHint: "请上传截图（item.parse_image）或手动填写尺寸。",
            };
          }
          if (!fetched.ok)
            return blocked(
              /ssrf|invalid|unsupported/.test(fetched.reason) ? "unsupported_url" : "network_error",
              fetched.reason,
              fetched.message,
            );
          let summary = extractHtmlSummary(fetched.html, url);
          // Shopify exposes a same-origin product document. Never follow it across hosts.
          if (
            platform === "shopify" &&
            fetched.status === 200 &&
            !summary.ogImage &&
            (!summary.wall || summary.wall === "js_rendered")
          ) {
            const productUrl = new URL(url);
            const remaining = (input.timeoutMs ?? DEFAULT_URL_TIMEOUT_MS) - (Date.now() - started);
            if (remaining > 0 && /\/products\/[\w%-]+\/?$/.test(productUrl.pathname)) {
              productUrl.search = "";
              productUrl.hash = "";
              productUrl.pathname = `${productUrl.pathname.replace(/\/$/, "")}.json`;
              const json = await fetchHtmlSafely({
                rawUrl: productUrl.href,
                http,
                fetchImpl,
                allowRedirects: false,
                timeoutMs: remaining,
                maxBytes: input.maxBytes,
              });
              if (json.ok && json.status === 200 && json.html.trimStart().startsWith("{")) {
                const data = structuredProduct(json.html, url);
                if (data.imageUrl || data.title)
                  summary = {
                    ...summary,
                    wall: undefined,
                    ogImage: data.imageUrl,
                    ogTitle: summary.ogTitle ?? data.title,
                    price: summary.price ?? data.price,
                    brand: summary.brand ?? data.brand,
                  };
              }
            }
          }
          if (fetched.status >= 400 || summary.wall) {
            const reason =
              summary.wall ??
              (fetched.status === 401 || fetched.status === 403
                ? "login_wall"
                : fetched.status === 429
                  ? "captcha"
                  : "network_error");
            return blocked(
              reason,
              fetched.status >= 400 ? `http_${fetched.status}` : "anti_bot_challenge",
              "请粘贴商品图或尺码表。",
            );
          }
          let item: ParsedUpperItem = {
            title: summary.ogTitle ?? summary.title,
            category: "apparel",
            imageUrl: summary.ogImage,
            price: summary.price,
            brand: summary.brand,
            sizeChart: summary.sizeChart,
          };

          let sourceMode: "llm_enhanced" | "html_rules" = "html_rules";
          try {
            const llm = currentLlm();
            if (llm && (summary.visibleText || summary.sizeTableSnippet)) {
              const raw = await llm.complete(
                [
                  {
                    role: "system",
                    content: PARSE_URL_SYSTEM_PROMPT,
                  },
                  {
                    role: "user",
                    content: canonicalJsonStringify({
                      url: fetched.finalUrl,
                      title: summary.title,
                      ogTitle: summary.ogTitle,
                      description: summary.description,
                      sizeTableSnippet: summary.sizeTableSnippet,
                      visibleText: summary.visibleText.slice(0, 3200),
                    }),
                  },
                ],
                { temperature: 0.1 },
              );
              const enhanced = parseLlmJson(raw, LlmUrlItemSchema);
              if (enhanced) {
                item = mergeUrlItem(item, enhanced);
                sourceMode = "llm_enhanced";
              }
            }
          } catch {
            // LLM 抽取失败时无缝保留 HTML 规则提取结果
          }

          const missingFields = computeMissingFields(item);
          const complete = Boolean(item.imageUrl && item.sizeChart.length);
          if (
            !item.title &&
            !item.imageUrl &&
            !item.sizeChart.length &&
            !item.garmentLengthCm &&
            !item.garmentChestCm
          )
            return blocked("unsupported_url", "no_product", "请粘贴商品图或尺码表。");
          const hasSizes =
            item.sizeChart.length > 0 ||
            item.garmentChestCm !== undefined ||
            item.garmentLengthCm !== undefined;

          return {
            parseStatus: complete ? ("parsed" as const) : ("partial" as const),
            platformHint: platform,
            ...(!complete
              ? {
                  recommendedFallback: "paste_images" as const,
                  blockReason: !item.sizeChart.length ? ("no_size_chart" as const) : undefined,
                }
              : {}),
            status: hasSizes ? ("succeeded" as const) : ("partial" as const),
            url: fetched.finalUrl,
            sourceMode,
            item,
            sizeTableSnippet: summary.sizeTableSnippet,
            missingFields,
            ...(hasSizes
              ? {}
              : {
                  fallbackHint:
                    "网页未包含完整尺码数值，建议补充尺码表截图（item.parse_image）或手动填写缺失字段。",
                }),
          };
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "item.parse_image",
        risk: "read",
        input: ParseImageInput,
        output: ParseImageOutput,
        handler: async (input) => {
          if (!assets) {
            return {
              status: "failed" as const,
              assetId: input.assetId,
              confidence: 0,
              missingFields: [],
              reason: "asset_store_missing",
              message: "未挂载 AssetStore，无法读取商品图片。",
            };
          }

          const asset = await assets.get(input.assetId);
          if (!asset) {
            return {
              status: "failed" as const,
              assetId: input.assetId,
              confidence: 0,
              missingFields: [],
              reason: "asset_not_found",
              message: `未找到图片资产 ${input.assetId}`,
            };
          }

          const llm = currentLlm();
          if (!llm) {
            return {
              status: "fallback_required" as const,
              assetId: input.assetId,
              confidence: 0,
              missingFields: [
                "title",
                "brand",
                "garmentLengthCm",
                "garmentChestCm",
                "garmentShoulderCm",
                "sleeveLengthCm",
                "fitStyle",
                "fabric",
                "sizeChart",
              ],
              reason: "llm_unconfigured",
              message: "尚未配置多模态 LLM 服务，无法自动识别图片中的尺码表。",
              fallbackHint: "请在设置页配置兼容多模态的 LLM，或手动录入上衣实测尺寸。",
            };
          }

          const dataUrl = `data:${asset.info.mime};base64,${Buffer.from(asset.bytes).toString("base64")}`;
          try {
            const callOptions: MultimodalCompletionOptions = {
              temperature: 0.1,
              responseFormat: "json_object",
              images: [dataUrl],
            };
            const userPrompt = input.hints?.trim()
              ? `${PARSE_IMAGE_USER_PREFIX}\n补充提示：${input.hints.trim()}`
              : PARSE_IMAGE_USER_PREFIX;
            const raw = await llm.complete(
              [
                {
                  role: "system",
                  content: PARSE_IMAGE_SYSTEM_PROMPT,
                },
                {
                  role: "user",
                  content: userPrompt,
                },
              ],
              callOptions as { temperature?: number },
            );

            const parsed = parseLlmJson(raw, LlmImageItemSchema);
            if (!parsed) {
              return {
                status: "fallback_required" as const,
                assetId: input.assetId,
                confidence: 0,
                missingFields: [
                  "garmentLengthCm",
                  "garmentChestCm",
                  "garmentShoulderCm",
                  "sleeveLengthCm",
                  "sizeChart",
                ],
                reason: "llm_invalid_json",
                message: "多模态模型返回无法解析为有效尺码 JSON。",
                fallbackHint: "请尝试上传更清晰的尺码表局部截图，或手动微调录入。",
              };
            }

            const missingFields = computeMissingFields(parsed.item);
            const hasStructuredMetrics =
              parsed.item.sizeChart.length > 0 ||
              parsed.item.garmentChestCm !== undefined ||
              parsed.item.garmentLengthCm !== undefined ||
              parsed.item.garmentShoulderCm !== undefined;

            return {
              status: hasStructuredMetrics ? ("succeeded" as const) : ("partial" as const),
              assetId: input.assetId,
              item: parsed.item,
              confidence: parsed.confidence,
              missingFields,
              notes: parsed.notes,
              ...(hasStructuredMetrics
                ? {}
                : { fallbackHint: "未能从截图中识别出明确尺码数字，请手动补充缺失字段。" }),
            };
          } catch (error) {
            return {
              status: "fallback_required" as const,
              assetId: input.assetId,
              confidence: 0,
              missingFields: [
                "garmentLengthCm",
                "garmentChestCm",
                "garmentShoulderCm",
                "sleeveLengthCm",
                "sizeChart",
              ],
              reason: "llm_parse_failed",
              message: sanitizeParserError(error),
              fallbackHint: "多模态解析暂时不可用，请手动补充尺码表参数。",
            };
          }
        },
      }),
    );

    registrar.capability(
      defineCapability({
        id: "item.advise_fit",
        risk: "read",
        input: AdviseFitInput,
        output: AdviseFitOutput,
        handler: async (input, ctx) => {
          const offer: Offer =
            input.offer ??
            ({
              kind: "product",
              id: "parsed-upper-item",
              category: input.item?.category || "apparel",
              title: input.item?.title ?? "上衣单品",
              brand: input.item?.brand,
              sizeChart:
                input.item && input.item.sizeChart.length > 0
                  ? { unit: "cm", rows: input.item.sizeChart }
                  : undefined,
              images: [],
              attributes: {
                ...(input.item?.fitStyle ? { fit: input.item.fitStyle } : {}),
                ...(input.item?.fabric ? { fabric: input.item.fabric } : {}),
              },
            } satisfies Offer);

          const [profile, history, fitAdvice] = await Promise.all([
            ctx
              .call("profile.get", { domains: ["body"] })
              .then((res) => res as ProfileView)
              .catch(() => ({}) as ProfileView),
            ctx
              .call("history.list", { category: "apparel" })
              .then((res) => res as HistoryView)
              .catch(() => ({ purchases: [], feedback: [] }) as HistoryView),
            ctx
              .call("fit.recommend", { category: "apparel", offer })
              .then((res) => res as FitAdvice)
              .catch(
                () =>
                  ({
                    category: "apparel",
                    offerId: offer.id,
                    generatedAt: ctx.now().toISOString(),
                    result: { score: 0, confidence: 0, reasons: [] },
                  }) satisfies FitAdvice,
              ),
          ]);

          return generateUpperFitAdvice({
            llm: currentLlm(),
            profile,
            history,
            fitAdvice,
            offer,
            item: input.item,
            selectedSize: input.selectedSize,
            notes: input.notes,
            enablePromptCacheKey: input.enablePromptCacheKey,
            promptCacheKey: input.promptCacheKey,
          });
        },
      }),
    );
  },
});
