import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { HttpClient } from "@freestyle/sdk";

export const DEFAULT_URL_TIMEOUT_MS = 8_000;
export const DEFAULT_URL_MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 5;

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
  if (a === 168 && b === 63 && c === 129 && d === 16) return true;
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
  if (
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
    return true;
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

function isBlockedIpv6Literal(rawHost: string) {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  // Allow global unicast only, excluding transition and documentation prefixes.
  return (
    host.includes(":") &&
    (!/^[23][0-9a-f]{3}:/.test(host) || /^(2002:|2001:(?:0*:|db8:))/.test(host))
  );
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

  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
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
  | { readonly ok: true; readonly finalUrl: string; readonly html: string; readonly status: number }
  | { readonly ok: false; readonly reason: string; readonly message: string };

const POLITE_HEADERS: Record<string, string> = {
  Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  "User-Agent": "FreestyleItemParser/0.1 (+respectful-link-preview)",
};

type FetchHandler = {
  onConnect(abort: () => void): void;
  onError(error: Error): void;
  onHeaders(status: number, headers: string[], resume: () => void, message: string): boolean;
  onData(data: Buffer): boolean;
  onComplete(trailers: string[]): void;
};

// Keep Fetch auditing while pinning the connection to the validated DNS answer.
// Host and TLS verification continue to use the original hostname.
function pinnedDispatcher(url: URL, address: string, signal: AbortSignal) {
  return {
    dispatch(_options: unknown, handler: FetchHandler) {
      const request = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = request(
        url,
        {
          method: "GET",
          agent: false,
          family: isIP(address),
          signal,
          headers: { ...POLITE_HEADERS, "Accept-Encoding": "identity" },
          lookup: (_host, _opts, done) => done(null, address, isIP(address)),
        },
        (response) => {
          const resume = () => response.resume();
          response.on("error", (err) => handler.onError(err));
          if (
            !handler.onHeaders(
              response.statusCode ?? 500,
              response.rawHeaders,
              resume,
              response.statusMessage ?? "",
            )
          )
            response.pause();
          response.on("data", (data: Buffer) => {
            if (!handler.onData(data)) response.pause();
          });
          response.on("end", () => handler.onComplete(response.rawTrailers));
        },
      );
      req.on("error", (error) => handler.onError(error));
      handler.onConnect(() => req.destroy());
      req.end();
      return true;
    },
  };
}

async function boundedText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > limit)
      throw new Error("response_too_large");
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("response_too_large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = Buffer.concat(chunks);
  const charset = response.headers.get("content-type")?.match(/charset=["']?([\w-]+)/i)?.[1];
  return new TextDecoder(
    charset && /^(gbk|gb2312|gb18030|big5)$/i.test(charset) ? charset : "utf-8",
  ).decode(bytes);
}

function failure(reason: string, message: string): SafeFetchResult {
  return { ok: false, reason, message };
}

export async function fetchHtmlSafely(options: {
  rawUrl: string;
  http?: HttpClient;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  allowRedirects?: boolean;
}): Promise<SafeFetchResult> {
  const initial = validateSafeHttpUrl(options.rawUrl);
  if (!initial.ok) return initial;
  const { http, fetchImpl } = options;
  if (!http && !fetchImpl) return failure("http_client_missing", "未配置 HTTP 客户端。");
  const maxBytes = Math.min(2_000_000, options.maxBytes ?? DEFAULT_URL_MAX_BYTES);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("timeout"));
    }, options.timeoutMs ?? DEFAULT_URL_TIMEOUT_MS);
  });
  let url = initial.url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const addresses = isIP(hostname)
        ? [{ address: hostname }]
        : await Promise.race([lookup(hostname, { all: true }), timeout]);
      const first = addresses.find(({ address }) => isIP(address) === 4) ?? addresses[0];
      if (
        !first ||
        addresses.some(
          ({ address }) =>
            !isIP(address) || isBlockedIpv4Literal(address) || isBlockedIpv6Literal(address),
        )
      ) {
        return failure("ssrf_blocked", "已拦截非公网地址。");
      }
      let response: Response;
      if (fetchImpl) {
        const init = {
          method: "GET",
          headers: POLITE_HEADERS,
          redirect: "manual" as const,
          signal: controller.signal,
          dispatcher: pinnedDispatcher(
            url,
            first.address,
            controller.signal,
          ) as unknown as NonNullable<RequestInit["dispatcher"]>,
        };
        response = await Promise.race([fetchImpl(url.href, init), timeout]);
      } else if (http) {
        const res = await Promise.race([
          http.request({ method: "GET", url: url.href, headers: POLITE_HEADERS }),
          timeout,
        ]);
        response = new Response([204, 205, 304].includes(res.status) ? null : res.body, {
          status: res.status,
          headers: res.headers,
        });
      } else throw new Error("missing_client");
      if (response.redirected) {
        await response.body?.cancel();
        return failure("redirect_invalid", "不支持自动跳转的请求客户端。");
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        if (hop === MAX_REDIRECTS || options.allowRedirects === false)
          return failure("too_many_redirects", "网页重定向次数过多。");
        const location = response.headers.get("location");
        if (!location) return failure("redirect_invalid", "缺少重定向地址。");
        const next = validateSafeHttpUrl(new URL(location, url).href);
        if (!next.ok) return next;
        url = next.url;
        continue;
      }
      const mime = response.headers.get("content-type");
      if (mime && !/text\/|html|xml|json/i.test(mime)) {
        await response.body?.cancel();
        return failure("unsupported_content_type", "目标链接不是商品网页。");
      }
      const html = await Promise.race([boundedText(response, maxBytes), timeout]);
      return { ok: true, html, status: response.status, finalUrl: url.href };
    }
    return failure("too_many_redirects", "重定向过多。");
  } catch (error) {
    if (controller.signal.aborted) return failure("timeout", "网页请求超时。");
    if (error instanceof Error && error.message === "response_too_large")
      return failure("response_too_large", "网页过大。");
    return failure("network_error", "商品页请求失败。");
  } finally {
    clearTimeout(timer);
  }
}
