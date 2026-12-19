import type { ParsedUpperItem } from "./contracts";
import { amount, publicImage, structuredProduct } from "./product";

export interface ExtractedHtmlSummary {
  readonly title?: string;
  readonly ogTitle?: string;
  readonly ogImage?: string;
  readonly description?: string;
  readonly price?: number;
  readonly brand?: string;
  readonly wall?: "login_wall" | "captcha" | "js_rendered";
  readonly visibleText: string;
  readonly sizeTableSnippet?: string;
  readonly sizeChart: ParsedUpperItem["sizeChart"];
  readonly antiBotDetected: boolean;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "));
}

function extractMetaContent(html: string, attrValue: string): string | undefined {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const target = attrValue.toLowerCase();
  for (const tag of metaTags) {
    const propMatch = /\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const prop = (propMatch?.[1] ?? propMatch?.[2] ?? propMatch?.[3] ?? "").toLowerCase();
    if (prop !== target) {
      continue;
    }
    const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const content = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3];
    if (content?.trim()) {
      return decodeHtmlEntities(content);
    }
  }
  return undefined;
}

function extractTableRows(html: string): string[] {
  const lines: string[] = [];
  const tables = html.match(/<table\b[\s\S]*?<\/table>/gi) ?? [];
  for (const table of tables) {
    const rows = table.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];
    for (const row of rows) {
      const cells = [...row.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) =>
        stripTags(m[1] ?? ""),
      );
      const nonEmpty = cells.filter(Boolean);
      if (nonEmpty.length >= 2) {
        lines.push(cells.join(" | "));
      }
    }
  }
  return lines;
}

const SIZE_KEYWORDS = /尺码|胸围|衣长|肩宽|袖长|腰围|下摆|chest|bust|length|shoulder|sleeve|size/i;

const COLUMN_MAP: Array<{ pattern: RegExp; key: string }> = [
  { pattern: /胸围|chest|bust/i, key: "chestCm" },
  { pattern: /肩宽|shoulder/i, key: "shoulderWidthCm" },
  { pattern: /袖长|sleeve/i, key: "sleeveLengthCm" },
  { pattern: /衣长|length/i, key: "garmentLengthCm" },
  { pattern: /腰围|waist/i, key: "waistCm" },
];

function parseSizeChartFromRows(tableLines: readonly string[]): ParsedUpperItem["sizeChart"] {
  for (let i = 0; i < tableLines.length; i += 1) {
    const headerCells = (tableLines[i] ?? "").split("|").map((c) => c.trim());
    if (headerCells.some((cell) => /inches|英寸|\bin\b/i.test(cell))) continue;
    const labelIndex = headerCells.findIndex((cell) => /尺码|码数|size/i.test(cell));
    const colMapping = new Map<number, string>();
    headerCells.forEach((cell, idx) => {
      for (const entry of COLUMN_MAP) {
        if (entry.pattern.test(cell)) {
          colMapping.set(idx, entry.key);
          break;
        }
      }
    });
    if (colMapping.size === 0) {
      continue;
    }

    const parsedRows: ParsedUpperItem["sizeChart"] = [];
    for (let j = i + 1; j < tableLines.length; j += 1) {
      const cells = (tableLines[j] ?? "").split("|").map((c) => c.trim());
      const label = cells[Math.max(0, labelIndex)];
      if (!label || !/^(?:[XSML]{1,4}|[234]?XL|均码|F|ONE\s*SIZE|\d{2,3})$/i.test(label)) {
        if (parsedRows.length > 0) {
          break;
        }
        continue;
      }
      const measurements: Record<string, number> = {};
      for (const [colIdx, key] of colMapping.entries()) {
        const rawCell = cells[colIdx];
        const numMatch = /(\d+(?:\.\d+)?)/.exec(rawCell ?? "");
        if (numMatch?.[1]) {
          const val = Number(numMatch[1]);
          if (Number.isFinite(val) && val > 0) {
            measurements[key] = val;
          }
        }
      }
      if (Object.keys(measurements).length > 0) {
        parsedRows.push({ label: label.toUpperCase(), measurements });
      }
    }
    if (parsedRows.length > 0) {
      return parsedRows;
    }
  }
  return [];
}

const ANTI_BOT_PATTERNS = [
  /verify you are human/i,
  /cf-browser-verification/i,
  /attention required!\s*\|\s*cloudflare/i,
  /just a moment\.\.\./i,
  /captcha/i,
  /robot check/i,
  /access denied/i,
  /请完成安全验证|滑动验证|访问受限|人机验证/,
];

export function extractHtmlSummary(html: string, base: string): ExtractedHtmlSummary {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1] ? stripTags(titleMatch[1]) : undefined;
  const data = structuredProduct(html, base);
  const ogTitle = extractMetaContent(html, "og:title") ?? data.title;
  const ogImage =
    publicImage(
      extractMetaContent(html, "og:image") ?? extractMetaContent(html, "og:image:url"),
      base,
    ) ?? data.imageUrl;
  const price =
    amount(
      extractMetaContent(html, "product:price:amount") ?? extractMetaContent(html, "product:price"),
    ) ?? data.price;
  const description =
    extractMetaContent(html, "og:description") ?? extractMetaContent(html, "description");

  const sanitizedHtml = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ");

  const tableLines = extractTableRows(sanitizedHtml);
  const sizeChart = parseSizeChartFromRows(tableLines);

  const lineOriented = sanitizedHtml
    .replace(/<\/(?:p|div|li|tr|h[1-6]|br|section|article|dd|dt)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const textLines = lineOriented
    .split(/\r?\n/)
    .map((line) => decodeHtmlEntities(line))
    .filter(Boolean);

  const visibleText = textLines.join("\n").slice(0, 6000);
  const snippetLines = [
    ...tableLines.filter((line) => SIZE_KEYWORDS.test(line) || /\d{2,3}/.test(line)),
    ...textLines.filter((line) => SIZE_KEYWORDS.test(line)),
  ];
  const uniqueSnippets = [...new Set(snippetLines)].slice(0, 20);
  const sizeTableSnippet =
    uniqueSnippets.length > 0 ? uniqueSnippets.join("\n").slice(0, 1800) : undefined;

  const location = new URL(base);
  const checkSample = `${title ?? ""}\n${visibleText.slice(0, 1500)}`;
  const antiBotDetected =
    ANTI_BOT_PATTERNS.some((pattern) => pattern.test(checkSample)) &&
    !sizeTableSnippet &&
    visibleText.length < 2500;

  return {
    title: title || undefined,
    brand: data.brand,
    price,
    wall:
      antiBotDetected ||
      /滑块验证|拖动滑块|请向右滑动/i.test(checkSample) ||
      (!sizeChart.length && /验证码|captcha[-_]container|nc_1_n1z/.test(sanitizedHtml))
        ? "captcha"
        : (!sizeChart.length &&
              /请先登录|登录后(?:查看|访问)|账号登录|扫码登录|sign in to (?:view|continue)|log in to (?:view|continue)/i.test(
                checkSample,
              )) ||
            /^login\.|\/login(?:[/?#.]|$)/i.test(location.hostname + location.pathname) ||
            (!sizeChart.length &&
              (/type=["']password["']/i.test(sanitizedHtml) ||
                /^(?:登录|login|log in|sign in)(?:\s|[-|_]|$)/i.test(title ?? "")))
          ? "login_wall"
          : !ogTitle &&
              !ogImage &&
              !sizeChart.length &&
              (/(?:enable javascript|请开启javascript)/i.test(checkSample) ||
                (/<script\b|id=["'](?:app|root|__next)["']/i.test(html) &&
                  visibleText.length < 100))
            ? "js_rendered"
            : undefined,
    ogTitle,
    ogImage,
    description,
    visibleText,
    sizeTableSnippet,
    sizeChart,
    antiBotDetected,
  };
}
