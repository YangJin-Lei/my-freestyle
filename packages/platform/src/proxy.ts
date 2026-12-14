import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import type { Config } from "./config";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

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
  let host: string;
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost")) {
    return true;
  }
  if (!noProxyList) {
    return false;
  }
  const entries = noProxyList
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === "*") {
      return true;
    }
    const normalized = entry.startsWith(".") ? entry.slice(1) : entry;
    const bare = normalized.split(":")[0] ?? normalized;
    if (bare && (host === bare || host.endsWith(`.${bare}`))) {
      return true;
    }
  }
  return false;
}

function buildHeadersObject(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    out[key] = value;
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

function readNodeResponse(res: http.IncomingMessage): Promise<Response> {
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
      const body = status === 204 || status === 205 || status === 304 ? null : bodyBuffer;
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
        hostname: proxy.hostname,
        port: proxyPort,
        method: req.method,
        path: target.href,
        headers,
      },
      (res) => {
        void readNodeResponse(res).then(resolve, reject);
      },
    );
    const onAbort = () => {
      proxyReq.destroy(new DOMException("The operation was aborted.", "AbortError"));
    };
    if (req.signal.aborted) {
      onAbort();
      return;
    }
    req.signal.addEventListener("abort", onAbort, { once: true });
    proxyReq.on("error", (err) => {
      req.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    proxyReq.on("close", () => {
      req.signal.removeEventListener("abort", onAbort);
    });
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
  const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
  const auth = proxyAuthHeader(proxy);
  const connectFn = proxy.protocol === "https:" ? https.request : http.request;

  return await new Promise<Response>((resolve, reject) => {
    const connectReq = connectFn({
      hostname: proxy.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: authority,
      headers: {
        host: authority,
        ...(auth ? { "proxy-authorization": auth } : {}),
      },
    });

    const onAbort = () => {
      connectReq.destroy(new DOMException("The operation was aborted.", "AbortError"));
    };
    if (req.signal.aborted) {
      onAbort();
      return;
    }
    req.signal.addEventListener("abort", onAbort, { once: true });

    connectReq.on("error", (err) => {
      req.signal.removeEventListener("abort", onAbort);
      reject(err);
    });

    connectReq.on("connect", (connectRes, socket) => {
      if ((connectRes.statusCode ?? 500) < 200 || (connectRes.statusCode ?? 500) >= 300) {
        socket.destroy();
        req.signal.removeEventListener("abort", onAbort);
        reject(new Error(`proxy_connect_failed:${connectRes.statusCode ?? 0}`));
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: target.hostname,
      });

      const onTunnelAbort = () => {
        tlsSocket.destroy(new DOMException("The operation was aborted.", "AbortError"));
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
          hostname: target.hostname,
          port: targetPort,
          method: req.method,
          path: `${target.pathname}${target.search}`,
          headers,
          createConnection: () => tlsSocket,
          agent: false,
        },
        (res) => {
          void readNodeResponse(res)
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
    const req = new Request(input, init);
    if (shouldBypassProxy(req.url, noProxy)) {
      return baseFetch(input, init);
    }
    const target = new URL(req.url);
    const bodyBytes = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
    if (target.protocol === "https:") {
      return sendViaHttpsConnectTunnel(target, parsedProxy, req, bodyBytes);
    }
    return sendViaHttpProxy(target, parsedProxy, req, bodyBytes);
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
