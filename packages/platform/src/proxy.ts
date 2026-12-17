import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import tls from "node:tls";
import type { Config } from "./config";

const LOOPBACK_HOSTS = new Set(["localhost", "[::1]", "0.0.0.0"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const REDIRECT_LIMIT = 20;
const PROXY_TIMEOUT_MS = 180_000;
const CROSS_ORIGIN_HEADERS = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "cookie2",
  "api-key",
  "x-api-key",
  "x-goog-api-key",
  "x-auth-token",
  "x-access-token",
  "x-amz-security-token",
  "referer",
  "origin",
  "host",
];

export interface ProxyConfig {
  readonly proxyUrl?: string;
  readonly proxyOrigin?: string;
  readonly noProxy?: string;
}

export interface ProxyFetchOptions {
  readonly proxyUrl?: string;
  readonly noProxy?: string;
  readonly baseFetch?: typeof fetch;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const val of values) {
    const trimmed = val?.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return undefined;
}

/**
 * 解析进程环境变量与 config.toml 中的代理设置；仅保留源站 URL 用于日志展示，脱敏凭证。
 */
export function resolveProxyConfig(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly config?: Pick<Config, "network">;
}): ProxyConfig {
  const env = options.env ?? process.env;
  const proxyUrl = firstNonEmpty(
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    env.ALL_PROXY,
    env.all_proxy,
    options.config?.network?.proxy,
  );
  const noProxy = firstNonEmpty(env.NO_PROXY, env.no_proxy, options.config?.network?.noProxy);
  if (!proxyUrl) {
    return { noProxy };
  }
  const proxyOrigin = sanitizeProxyOrigin(proxyUrl);
  if (!proxyOrigin) {
    return { noProxy };
  }
  return { proxyUrl, proxyOrigin, noProxy };
}

export function sanitizeProxyOrigin(proxyUrl: string): string | undefined {
  try {
    const parsed = new URL(proxyUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
}

/**
 * 判断目标地址是否应当绕过代理（默认放行所有 127.0.0.1 / localhost / ::1 本地环回流量）。
 */
export function shouldBypassProxy(targetUrl: string, noProxyList?: string): boolean {
  let target: URL;
  try {
    target = new URL(targetUrl);
  } catch {
    return false;
  }
  const host = target.hostname.replace(/\.$/, "");
  if (
    LOOPBACK_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  ) {
    return true;
  }
  const port = target.port || (target.protocol === "https:" ? "443" : "80");
  for (const raw of noProxyList?.split(",") ?? []) {
    const entry = raw.trim().toLowerCase();
    if (entry === "*") return true;
    const rule = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    let ruleHost = rule?.[1] ?? (entry.includes(":") ? `[${entry}]` : "");
    if (!ruleHost || (rule?.[2] && Number(rule[2]) !== Number(port))) continue;
    if (ruleHost.startsWith("[")) {
      try {
        ruleHost = new URL(`http://${ruleHost}`).hostname;
      } catch {
        continue;
      }
      if (host === ruleHost) return true;
    } else {
      ruleHost = ruleHost.replace(/^\*?\./, "").replace(/\.$/, "");
      if (host === ruleHost || (!isIP(ruleHost) && host.endsWith(`.${ruleHost}`))) return true;
    }
  }
  return false;
}

function buildHeadersObject(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    if (key !== "proxy-authorization") out[key] = value;
  });
  return out;
}

function proxyAuthHeader(proxyParsed: URL): string | undefined {
  if (!proxyParsed.username && !proxyParsed.password) {
    return undefined;
  }
  const raw = `${decodeURIComponent(proxyParsed.username)}:${decodeURIComponent(proxyParsed.password)}`;
  return `Basic ${Buffer.from(raw).toString("base64")}`;
}

function readNodeResponse(res: http.IncomingMessage, method: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    res.on("end", () => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            headers.append(key, item);
          }
        } else if (typeof value === "string") {
          headers.set(key, value);
        }
      }
      const bodyBuffer = Buffer.concat(chunks);
      const status = res.statusCode ?? 200;
      const body =
        method === "HEAD" || status === 204 || status === 205 || status === 304 ? null : bodyBuffer;
      resolve(new Response(body, { status, statusText: res.statusMessage ?? "", headers }));
    });
    res.on("error", reject);
  });
}

async function sendViaHttpProxy(
  target: URL,
  proxy: URL,
  req: Request,
  bodyBytes: Buffer | undefined,
): Promise<Response> {
  const headers = buildHeadersObject(req);
  headers.host = target.host;
  const auth = proxyAuthHeader(proxy);
  if (auth && !headers["proxy-authorization"]) {
    headers["proxy-authorization"] = auth;
  }
  if (bodyBytes !== undefined) {
    headers["content-length"] = String(bodyBytes.byteLength);
  }

  const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
  const requestFn = proxy.protocol === "https:" ? https.request : http.request;

  return await new Promise<Response>((resolve, reject) => {
    const proxyReq = requestFn(
      {
        hostname: proxy.hostname.replace(/^\[|\]$/g, ""),
        port: proxyPort,
        method: req.method,
        path: target.href,
        headers,
      },
      (res) => {
        void readNodeResponse(res, req.method).then(resolve, reject);
      },
    );
    const onAbort = () => {
      const reason = req.signal.reason;
      proxyReq.destroy(
        reason instanceof Error
          ? reason
          : new DOMException("The operation was aborted.", "AbortError"),
      );
    };
    proxyReq.on("error", (err) => {
      req.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    proxyReq.on("close", () => {
      req.signal.removeEventListener("abort", onAbort);
    });
    if (req.signal.aborted) {
      onAbort();
      return;
    }
    req.signal.addEventListener("abort", onAbort, { once: true });
    if (bodyBytes) {
      proxyReq.write(bodyBytes);
    }
    proxyReq.end();
  });
}

async function sendViaHttpsConnectTunnel(
  target: URL,
  proxy: URL,
  req: Request,
  bodyBytes: Buffer | undefined,
): Promise<Response> {
  const targetPort = Number(target.port) || 443;
  const authority = `${target.hostname}:${targetPort}`;
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
  const auth = proxyAuthHeader(proxy);
  const connectFn = proxy.protocol === "https:" ? https.request : http.request;

  return await new Promise<Response>((resolve, reject) => {
    const connectReq = connectFn({
      hostname: proxy.hostname.replace(/^\[|\]$/g, ""),
      port: proxyPort,
      method: "CONNECT",
      path: authority,
      headers: {
        host: authority,
        ...(auth ? { "proxy-authorization": auth } : {}),
      },
    });

    const onAbort = () => {
      const reason = req.signal.reason;
      connectReq.destroy(
        reason instanceof Error
          ? reason
          : new DOMException("The operation was aborted.", "AbortError"),
      );
    };
    connectReq.on("error", (err) => {
      req.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    if (req.signal.aborted) {
      onAbort();
      return;
    }
    req.signal.addEventListener("abort", onAbort, { once: true });

    connectReq.on("connect", (connectRes, socket) => {
      if ((connectRes.statusCode ?? 500) < 200 || (connectRes.statusCode ?? 500) >= 300) {
        socket.destroy();
        req.signal.removeEventListener("abort", onAbort);
        reject(
          Object.assign(new Error(`proxy_connect_failed:${connectRes.statusCode ?? 0}`), {
            code: "PROXY_CONNECT_FAILED",
          }),
        );
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        host: hostname,
        servername: isIP(hostname) ? undefined : hostname,
      });

      const onTunnelAbort = () => {
        const reason = req.signal.reason;
        tlsSocket.destroy(
          reason instanceof Error
            ? reason
            : new DOMException("The operation was aborted.", "AbortError"),
        );
      };
      req.signal.removeEventListener("abort", onAbort);
      req.signal.addEventListener("abort", onTunnelAbort, { once: true });

      const headers = buildHeadersObject(req);
      headers.host = target.host;
      if (bodyBytes !== undefined) {
        headers["content-length"] = String(bodyBytes.byteLength);
      }

      const upstreamReq = https.request(
        {
          hostname,
          port: targetPort,
          method: req.method,
          path: `${target.pathname}${target.search}`,
          headers,
          createConnection: () => tlsSocket,
        },
        (res) => {
          void readNodeResponse(res, req.method)
            .then(resolve, reject)
            .finally(() => {
              req.signal.removeEventListener("abort", onTunnelAbort);
            });
        },
      );

      upstreamReq.on("error", (err) => {
        req.signal.removeEventListener("abort", onTunnelAbort);
        reject(err);
      });

      if (bodyBytes) {
        upstreamReq.write(bodyBytes);
      }
      upstreamReq.end();
    });

    connectReq.end();
  });
}

/**
 * 构造支持本地 HTTP/HTTPS 代理的出网 fetch：
 * - 自动绕过 127.0.0.1 / localhost / ::1 及 NO_PROXY，不影响本地侧车通信；
 * - 未配置代理时零开销直接返回 baseFetch。
 */
export function createProxyAwareFetch(options: ProxyFetchOptions = {}): {
  readonly fetch: typeof fetch;
  readonly proxyOrigin?: string;
} {
  const baseFetch = options.baseFetch ?? fetch;
  const proxyOrigin = options.proxyUrl ? sanitizeProxyOrigin(options.proxyUrl) : undefined;
  if (!options.proxyUrl || !proxyOrigin) {
    return { fetch: baseFetch };
  }

  const parsedProxy = new URL(options.proxyUrl);
  const noProxy = options.noProxy;

  const proxiedFetch: typeof fetch = async (input, init) => {
    const initial = new Request(input, init);
    const signal = AbortSignal.any([initial.signal, AbortSignal.timeout(PROXY_TIMEOUT_MS)]);
    const headers = new Headers(initial.headers);
    headers.delete("proxy-authorization");
    let target = new URL(initial.url);
    let method = initial.method;
    let body = initial.body ? await initial.arrayBuffer() : undefined;

    for (let redirects = 0; ; redirects++) {
      signal.throwIfAborted();
      const request = new Request(target, {
        method,
        headers,
        body,
        signal,
        redirect: "manual",
        mode: initial.mode,
        cache: initial.cache,
        credentials: initial.credentials,
        keepalive: initial.keepalive,
        integrity: initial.integrity,
      });
      let response: Response;
      if (shouldBypassProxy(target.href, noProxy)) {
        response = await baseFetch(request);
      } else {
        const bytes = body ? Buffer.from(body) : undefined;
        response =
          target.protocol === "https:"
            ? await sendViaHttpsConnectTunnel(target, parsedProxy, request, bytes)
            : await sendViaHttpProxy(target, parsedProxy, request, bytes);
      }

      const location = response.headers.get("location");
      if (
        !REDIRECT_STATUSES.has(response.status) ||
        location === null ||
        initial.redirect === "manual"
      ) {
        if (redirects > 0 || !response.url) {
          Object.defineProperties(response, {
            url: { value: target.href },
            redirected: { value: redirects > 0 },
          });
        }
        return response;
      }
      await response.body?.cancel();
      if (initial.redirect === "error") throw new TypeError("proxy_redirect_disallowed");
      if (redirects >= REDIRECT_LIMIT) throw new TypeError("proxy_redirect_limit");
      const next = new URL(location, target);
      if (
        (next.protocol !== "http:" && next.protocol !== "https:") ||
        next.username ||
        next.password
      ) {
        throw new TypeError("proxy_redirect_invalid_target");
      }
      if (target.origin !== next.origin) {
        for (const header of CROSS_ORIGIN_HEADERS) headers.delete(header);
      }
      if (
        (response.status === 303 && method !== "GET" && method !== "HEAD") ||
        ((response.status === 301 || response.status === 302) && method === "POST")
      ) {
        method = "GET";
        body = undefined;
        for (const name of [
          "content-encoding",
          "content-language",
          "content-length",
          "content-location",
          "content-type",
        ]) {
          headers.delete(name);
        }
      }
      target = next;
    }
  };

  return { fetch: proxiedFetch, proxyOrigin };
}

export function resolveOutboundFetch(options: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly config?: Pick<Config, "network">;
  readonly baseFetch?: typeof fetch;
}): {
  readonly fetch: typeof fetch;
  readonly proxyOrigin?: string;
} {
  const resolved = resolveProxyConfig({ env: options.env, config: options.config });
  return createProxyAwareFetch({
    proxyUrl: resolved.proxyUrl,
    noProxy: resolved.noProxy,
    baseFetch: options.baseFetch,
  });
}
