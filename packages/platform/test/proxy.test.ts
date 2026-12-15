import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Config } from "../src/config";
import {
  createProxyAwareFetch,
  resolveOutboundFetch,
  resolveProxyConfig,
  sanitizeProxyOrigin,
  shouldBypassProxy,
} from "../src/proxy";

const serversToClose: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    serversToClose.splice(0).map(
      (srv) =>
        new Promise<void>((resolve) => {
          srv.close(() => resolve());
        }),
    ),
  );
});

async function startServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("unexpected_server_address");
  }
  serversToClose.push(server);
  return { server, port: addr.port };
}

describe("outbound proxy support", () => {
  it("NO_PROXY 识别默认端口、指定端口和规范化 IPv6 地址", () => {
    expect(shouldBypassProxy("https://img.example.invalid/a", ".example.invalid:443")).toBe(true);
    expect(shouldBypassProxy("https://img.example.invalid:7443/a", ".example.invalid:443")).toBe(
      false,
    );
    expect(shouldBypassProxy("http://[2001:db8::1]:8080/a", "[2001:0db8::1]:8080")).toBe(true);
    expect(shouldBypassProxy("http://[2001:db8::1]:8081/a", "[2001:db8::1]:8080")).toBe(false);
    expect(shouldBypassProxy("http://127.example.invalid")).toBe(false);
  });

  it("跟随相对与跨源跳转，重新评估 NO_PROXY 并去除跨源鉴权", async () => {
    const seen: unknown[] = [];
    const direct: Request[] = [];
    const { port } = await startServer((req, res) => {
      seen.push([req.url, req.method, req.headers.authorization, req.headers["content-type"]]);
      if (req.url?.endsWith("/images")) res.writeHead(303, { Location: "/redirected" });
      else res.writeHead(302, { Location: "http://cdn.example.invalid:8787/result" });
      res.end();
    });
    const { fetch } = createProxyAwareFetch({
      proxyUrl: `http://127.0.0.1:${port}`,
      noProxy: "cdn.example.invalid:8787",
      baseFetch: async (input, init) => {
        direct.push(new Request(input, init));
        return new Response("image");
      },
    });
    const init = {
      method: "POST",
      headers: {
        authorization: "Bearer sample",
        "x-api-key": "sample",
        "content-type": "text/plain",
      },
      body: "image generation",
    };
    const url = "http://provider.example.invalid/images";
    const result = await fetch(url, init);
    expect(await result.text()).toBe("image");
    expect(result.redirected).toBe(true);
    expect(result.url).toBe("http://cdn.example.invalid:8787/result");
    expect(seen).toEqual([
      [url, "POST", "Bearer sample", "text/plain"],
      ["http://provider.example.invalid/redirected", "GET", "Bearer sample", undefined],
    ]);
    expect(direct[0]?.headers.has("authorization")).toBe(false);
    expect(direct[0]?.headers.has("x-api-key")).toBe(false);
    expect(direct[0]?.method).toBe("GET");
    expect((await fetch(url, { ...init, redirect: "manual" })).status).toBe(303);
    await expect(fetch(url, { ...init, redirect: "error" })).rejects.toThrow(
      "proxy_redirect_disallowed",
    );
  });

  it("307 保留方法和内容，循环跳转达到上限即失败", async () => {
    const bodies: string[] = [];
    const { port } = await startServer((req, res) => {
      const pieces: Buffer[] = [];
      req.on("data", (piece: Buffer) => pieces.push(piece));
      req.on("end", () => {
        bodies.push(`${req.method}:${Buffer.concat(pieces).toString("utf8")}`);
        res.writeHead(307, { Location: "/loop" });
        res.end();
      });
    });
    const { fetch } = createProxyAwareFetch({ proxyUrl: `http://127.0.0.1:${port}` });
    await expect(
      fetch("http://provider.example.invalid/start", { method: "POST", body: "sample" }),
    ).rejects.toThrow("proxy_redirect_limit");
    expect(bodies).toHaveLength(21);
    expect(new Set(bodies)).toEqual(new Set(["POST:sample"]));
  });

  it("解析环境变量与 config.toml [network].proxy，并脱敏账号密码展示源站", () => {
    expect(sanitizeProxyOrigin("http://user:pass@127.0.0.1:7897/")).toBe("http://127.0.0.1:7897");

    const fromEnv = resolveProxyConfig({
      env: { HTTPS_PROXY: "http://alice:secret@127.0.0.1:7897" },
      config: Config.parse({ network: { proxy: "http://127.0.0.1:9999" } }),
    });
    expect(fromEnv.proxyOrigin).toBe("http://127.0.0.1:7897");

    const fromLower = resolveProxyConfig({
      env: { http_proxy: "http://127.0.0.1:7890" },
    });
    expect(fromLower.proxyOrigin).toBe("http://127.0.0.1:7890");

    const fromConfig = resolveProxyConfig({
      env: {},
      config: Config.parse({ network: { proxy: "http://127.0.0.1:7897" } }),
    });
    expect(fromConfig.proxyOrigin).toBe("http://127.0.0.1:7897");
  });

  it("自动绕过 127.0.0.1 / localhost / ::1 环回地址及 NO_PROXY，外部流量经代理转发", async () => {
    expect(shouldBypassProxy("http://127.0.0.1:8765/predict")).toBe(true);
    expect(shouldBypassProxy("http://localhost:3456/healthz")).toBe(true);
    expect(shouldBypassProxy("http://[::1]:8765/predict")).toBe(true);
    expect(shouldBypassProxy("https://openrouter.ai/api/v1/images")).toBe(false);
    expect(shouldBypassProxy("https://api.openai.com/v1", "openai.com")).toBe(true);

    const proxiedRequests: string[] = [];
    const { port: proxyPort } = await startServer((req, res) => {
      proxiedRequests.push(`${req.method ?? "GET"} ${req.url ?? ""}`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ via: "proxy", url: req.url }));
    });

    const baseCalls: string[] = [];
    const fakeBaseFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      baseCalls.push(url);
      return new Response(JSON.stringify({ via: "direct" }), { status: 200 });
    }) as unknown as typeof fetch;

    const { fetch: outboundFetch, proxyOrigin } = createProxyAwareFetch({
      proxyUrl: `http://127.0.0.1:${proxyPort}`,
      baseFetch: fakeBaseFetch,
    });
    expect(proxyOrigin).toBe(`http://127.0.0.1:${proxyPort}`);

    // 本地 Python Sidecar 等 loopback 请求直接走 baseFetch，不经过代理
    const localRes = await outboundFetch("http://127.0.0.1:8765/predict");
    expect((await localRes.json()) as { via: string }).toEqual({ via: "direct" });
    expect(baseCalls).toEqual(["http://127.0.0.1:8765/predict"]);
    expect(proxiedRequests).toHaveLength(0);

    // 外部 HTTP 目标经本地代理发出
    const remoteRes = await outboundFetch("http://example.invalid/v1/models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    });
    expect(remoteRes.status).toBe(200);
    expect(proxiedRequests).toEqual(["POST http://example.invalid/v1/models"]);
    expect(baseCalls).toHaveLength(1);
  });

  it("未配置代理时零开销透传原始 baseFetch", () => {
    const sentinel = (() => Promise.resolve(new Response("ok"))) as unknown as typeof fetch;
    const out = resolveOutboundFetch({ env: {}, config: Config.parse({}), baseFetch: sentinel });
    expect(out.proxyOrigin).toBeUndefined();
    expect(out.fetch).toBe(sentinel);
  });
});
