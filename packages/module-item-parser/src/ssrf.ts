import type { HttpClient } from "@freestyle/sdk";

export const DEFAULT_URL_TIMEOUT_MS = 8_000;
export const DEFAULT_URL_MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

export type UrlValidationResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string; readonly message: string };

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "host.docker.internal",
  "gateway.docker.internal",
]);

function isBlockedIPv4Parts(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true;
  }
  if (a === 0) {
    return true; // 0.0.0.0/8
  }
  if (a === 10) {
    return true; // 10.0.0.0/8
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true; // 100.64.0.0/10 CGNAT
  }
  if (a === 127) {
    return true; // 127.0.0.0/8 loopback
  }
  if (a === 169 && b === 254) {
    return true; // 169.254.0.0/16 link-local & cloud metadata
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true; // 172.16.0.0/12
  }
  if (a === 192 && b === 0 && c === 0) {
    return true; // 192.0.0.0/24
  }
  if (a === 192 && b === 168) {
    return true; // 192.168.0.0/16
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true; // 198.18.0.0/15 benchmark
  }
  if (a >= 224) {
    return true; // multicast & reserved
  }
  return false;
}

function parseIntegerIpv4(host: string): [number, number, number, number] | undefined {
  if (/^\d+$/.test(host)) {
    const num = Number(host);
    if (!Number.isSafeInteger(num) || num < 0 || num > 0xffffffff) {
      return undefined;
    }
    return [(num >>> 24) & 0xff, (num >>> 16) & 0xff, (num >>> 8) & 0xff, num & 0xff];
  }
  if (/^0x[0-9a-f]+$/i.test(host)) {
    const num = Number.parseInt(host, 16);
    if (!Number.isSafeInteger(num) || num < 0 || num > 0xffffffff) {
      return undefined;
    }
    return [(num >>> 24) & 0xff, (num >>> 16) & 0xff, (num >>> 8) & 0xff, num & 0xff];
  }
  return undefined;
}

function isBlockedIpv4Literal(host: string): boolean {
  const dotted = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (dotted) {
    return isBlockedIPv4Parts(
      Number(dotted[1]),
      Number(dotted[2]),
      Number(dotted[3]),
      Number(dotted[4]),
    );
  }
  const intParts = parseIntegerIpv4(host);
  if (intParts) {
    return isBlockedIPv4Parts(...intParts);
  }
  return false;
}

function isBlockedIpv6Literal(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) {
    return false;
  }
  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:1" || host === "0:0:0:0:0:0:0:0") {
    return true;
  }
  if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }
  const mappedV4 = /^(?:::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (mappedV4?.[1]) {
    return isBlockedIpv4Literal(mappedV4[1]);
  }
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mappedHex?.[1] && mappedHex[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return isBlockedIPv4Parts((hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
  }
  return false;
}

export function validateSafeHttpUrl(rawUrl: string): UrlValidationResult {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      reason: "invalid_url",
      message: "商品链接格式无效，请检查后重试。",
    };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      ok: false,
      reason: "ssrf_protocol_blocked",
      message: `仅支持 http/https 商品链接，已拦截协议 ${url.protocol}`,
    };
  }

  if (url.username || url.password) {
    return {
      ok: false,
      reason: "ssrf_credentials_blocked",
      message: "不允许在商品链接中携带认证凭据。",
    };
  }

  const host = url.hostname.toLowerCase();
  if (!host) {
    return { ok: false, reason: "invalid_url", message: "商品链接缺少主机名。" };
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa")
  ) {
    return {
      ok: false,
      reason: "ssrf_blocked",
      message: "已拦截内网或本机保留域名请求。",
    };
  }

  if (isBlockedIpv4Literal(host) || isBlockedIpv6Literal(host)) {
    return {
      ok: false,
      reason: "ssrf_blocked",
      message: "已拦截内网、回环或云元数据保留 IP 地址请求。",
    };
  }

  return { ok: true, url };
}

export type SafeFetchResult =
  | { readonly ok: true; readonly finalUrl: string; readonly html: string }
  | { readonly ok: false; readonly reason: string; readonly message: string };

const POLITE_HEADERS: Record<string, string> = {
  Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  "User-Agent": "FreestyleItemParser/0.1 (+respectful-link-preview)",
};

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes * 2) {
    throw new Error(`response_too_large:${declared}`);
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    const buf = Buffer.from(text, "utf8");
    return buf.byteLength > maxBytes ? buf.subarray(0, maxBytes).toString("utf8") : text;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength >= remaining) {
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function classifyStatusFailure(status: number): SafeFetchResult {
  if (status === 401 || status === 403) {
    return {
      ok: false,
      reason: `http_${status}`,
      message: `目标站点拒绝访问（HTTP ${status}，可能存在登录校验或反爬限制）。`,
    };
  }
  if (status === 429) {
    return {
      ok: false,
      reason: "http_429",
      message: "目标站点限流（HTTP 429），请稍后或改用商品截图解析。",
    };
  }
  if (status >= 500) {
    return {
      ok: false,
      reason: "http_5xx",
      message: `目标站点服务异常（HTTP ${status}）。`,
    };
  }
  return {
    ok: false,
    reason: `http_${status}`,
    message: `抓取页面失败（HTTP ${status}）。`,
  };
}

export async function fetchHtmlSafely(options: {
  readonly rawUrl: string;
  readonly http?: HttpClient;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_URL_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_URL_MAX_BYTES;

  const initial = validateSafeHttpUrl(options.rawUrl);
  if (!initial.ok) {
    return initial;
  }

  if (!options.http && !options.fetchImpl) {
    return {
      ok: false,
      reason: "http_client_missing",
      message: "未配置审计 HTTP 客户端，无法抓取外链网页。",
    };
  }

  let currentUrl = initial.url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (options.fetchImpl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await options.fetchImpl(currentUrl.href, {
          method: "GET",
          headers: POLITE_HEADERS,
          redirect: "manual",
          signal: controller.signal,
        });

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location) {
            return { ok: false, reason: "redirect_invalid", message: "重定向响应缺少目标地址。" };
          }
          const next = validateSafeHttpUrl(new URL(location, currentUrl).href);
          if (!next.ok) {
            return next;
          }
          currentUrl = next.url;
          continue;
        }

        if (!response.ok) {
          return classifyStatusFailure(response.status);
        }

        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
        if (
          contentType &&
          !contentType.includes("text/") &&
          !contentType.includes("html") &&
          !contentType.includes("xml") &&
          !contentType.includes("json")
        ) {
          return {
            ok: false,
            reason: "unsupported_content_type",
            message: `目标链接返回非网页内容（${contentType.split(";")[0]}）。`,
          };
        }

        const html = await readBoundedBody(response, maxBytes);
        return { ok: true, finalUrl: currentUrl.href, html };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          return {
            ok: false,
            reason: "timeout",
            message: `抓取商品网页超时（>${timeoutMs}ms）。`,
          };
        }
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.startsWith("response_too_large:")) {
          return {
            ok: false,
            reason: "response_too_large",
            message: "目标网页体积超过轻量抓取上限。",
          };
        }
        return {
          ok: false,
          reason: "network_error",
          message: `网络请求失败：${msg.slice(0, 160)}`,
        };
      } finally {
        clearTimeout(timer);
      }
    }

    const http = options.http;
    if (!http) {
      break;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        http.request({ method: "GET", url: currentUrl.href, headers: POLITE_HEADERS }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
        }),
      ]);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.location ?? response.headers.Location;
        if (!location) {
          return { ok: false, reason: "redirect_invalid", message: "重定向响应缺少目标地址。" };
        }
        const next = validateSafeHttpUrl(new URL(location, currentUrl).href);
        if (!next.ok) {
          return next;
        }
        currentUrl = next.url;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        return classifyStatusFailure(response.status);
      }

      const buf = Buffer.from(response.body, "utf8");
      const html =
        buf.byteLength > maxBytes ? buf.subarray(0, maxBytes).toString("utf8") : response.body;
      return { ok: true, finalUrl: currentUrl.href, html };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg === "timeout") {
        return {
          ok: false,
          reason: "timeout",
          message: `抓取商品网页超时（>${timeoutMs}ms）。`,
        };
      }
      return {
        ok: false,
        reason: "network_error",
        message: `网络请求失败：${msg.slice(0, 160)}`,
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  return {
    ok: false,
    reason: "too_many_redirects",
    message: "网页重定向次数过多。",
  };
}
