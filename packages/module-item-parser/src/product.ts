import { validateSafeHttpUrl } from "./ssrf";

const platforms: Record<string, string[]> = {
  taobao: ["taobao.com", "tb.cn", "taobao.cn"],
  tmall: ["tmall.com", "tmall.hk"],
  jd: ["jd.com", "jd.hk", "3.cn", "jingdong.com"],
  dewu: ["dewu.com", "poizon.com", "dw4.co"],
  xiaohongshu: ["xiaohongshu.com", "xhslink.com"],
  pinduoduo: ["pinduoduo.com", "yangkeduo.com", "pdd.com"],
  shopify: ["myshopify.com", "shop.app"],
};

export function platformHint(raw: string) {
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
    return Object.entries(platforms).find(([, domains]) =>
      domains.some((domain) => domain === host || host.endsWith(`.${domain}`)),
    )?.[0];
  } catch {
    return undefined;
  }
}

export function publicImage(value: unknown, base: string) {
  if (typeof value !== "string" || !value.trim()) return;
  try {
    const result = validateSafeHttpUrl(new URL(value, base).href);
    if (result.ok) return result.url.href;
  } catch {
    return;
  }
}

function string(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function first(value: unknown) {
  return Array.isArray(value) ? value[0] : value;
}
export function amount(value: unknown) {
  if (typeof value !== "number" && !string(value)) return;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

interface Product {
  title?: string;
  imageUrl?: string;
  price?: number;
  brand?: string;
}
export function structuredProduct(html: string, base: string) {
  const linked: Product = {};
  const embedded: Product = {};
  function read(value: unknown, ld: boolean, key: string, depth = 0) {
    if (!value || typeof value !== "object" || depth > 12) return;
    if (Array.isArray(value)) {
      for (const element of value.slice(0, 80)) read(element, ld, key, depth + 1);
      return;
    }
    const o = object(value);
    const product = ld ? linked : embedded;
    const type = o["@type"];
    if (
      ld
        ? [type].flat().some((v) => typeof v === "string" && /(?:^|\/)Product$/i.test(v))
        : /^(?:product|item|goods|goodsInfo|itemInfo|productDetails?|productInfo|skuInfo|productData|detail|pageProps)$/i.test(
            key,
          ) ||
          o.productName ||
          o.goodsName
    ) {
      const image = first(
        o.image ??
          o.images ??
          o.featured_image ??
          o.imageUrl ??
          o.mainPic ??
          o.picUrl ??
          o.goodsImg ??
          o.cover ??
          o.pics ??
          o.imageList,
      );
      const img = object(image);
      product.imageUrl ??= publicImage(img.url ?? img.src ?? img.contentUrl ?? image, base);
      product.title ??= string(o.title ?? o.name ?? o.productName ?? o.goodsName ?? o.itemTitle);
      product.brand ??= string(object(o.brand).name ?? o.brand ?? o.vendor);
      product.price ??= amount(
        object(first(o.offers)).price ?? object(first(o.variants)).price ?? o.price,
      );
    }
    for (const [field, child] of Object.entries(o)) read(child, ld, field, depth + 1);
  }
  function parse(raw: string, ld: boolean, key: string) {
    try {
      read(JSON.parse(raw), ld, key);
    } catch {
      /* Ignore malformed page data without executing scripts. */
    }
  }
  if (/^\s*[[{]/.test(html)) parse(html, false, "product");
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = match[1] ?? "";
    const raw = (match[2] ?? "").trim();
    if (/application\/ld\+json/i.test(attrs)) parse(raw, true, "");
    else if (/__NEXT_DATA__|application\/json|product-json/i.test(attrs))
      parse(raw, false, /product-json/i.test(attrs) ? "product" : "");
    else {
      const assignment =
        /(?:\b(meta\.product|meta|product|__INITIAL_STATE__|__PRELOADED_STATE__|__INIT_DATA__|g_page_config|itemInfo|goodsInfo))\s*=\s*/i.exec(
          raw,
        );
      if (!assignment) continue;
      const source = raw.slice(assignment.index + assignment[0].length);
      let quoted = false,
        level = 0;
      for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quoted && ch === "\\") {
          i++;
          continue;
        }
        if (ch === '"') quoted = !quoted;
        if (quoted) continue;
        if (ch === "{" || ch === "[") level++;
        if ((ch === "}" || ch === "]") && --level === 0) {
          parse(source.slice(0, i + 1), false, assignment[1]?.split(".").pop() ?? "");
          break;
        }
      }
    }
  }
  return {
    title: linked.title ?? embedded.title,
    imageUrl: linked.imageUrl ?? embedded.imageUrl,
    price: linked.price ?? embedded.price,
    brand: linked.brand ?? embedded.brand,
  };
}
