import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CapabilityRegistry, Ctx, Logger } from "@freestyle/core";
import { createConfirmationIssuer, createProviderStore, loadConfig } from "@freestyle/platform";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpApp } from "../src/index";

const ctx: Ctx = {
  call: async () => {
    throw new Error("unused");
  },
  emit: () => undefined,
  now: () => new Date("2026-01-01T00:00:00Z"),
};

const registry = {
  list: () => [
    { id: "test.ping", risk: "read" },
    { id: "test.side_effect", risk: "side_effect" },
    { id: "test.side_effect_b", risk: "side_effect" },
  ],
  get: (id: string) =>
    ({
      "test.ping": { id: "test.ping", risk: "read" },
      "test.side_effect": { id: "test.side_effect", risk: "side_effect" },
      "test.side_effect_b": { id: "test.side_effect_b", risk: "side_effect" },
    })[id] as never,
  call: async (id: string) => ({ pong: id }),
} as unknown as CapabilityRegistry;

function createApp(webDist?: string, withConfirmations = true) {
  return createHttpApp({
    registry,
    modules: [],
    packs: [],
    ctx,
    confirmations: withConfirmations ? createConfirmationIssuer() : undefined,
    webDist,
  });
}

const BASE = "http://127.0.0.1:3456";
const LOCAL_HEADERS = { Host: "127.0.0.1:3456" } as const;

function request(app: ReturnType<typeof createApp>, path: string, init?: RequestInit) {
  return app.request(`${BASE}${path}`, {
    ...init,
    headers: { ...LOCAL_HEADERS, ...init?.headers },
  });
}

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("createHttpApp 安全边界", () => {
  it("拒绝非 loopback 的 Origin（防跨站请求）", async () => {
    const app = createApp();
    const response = await request(app, "/api/system", {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "forbidden_origin" });
  });

  it("拒绝非 loopback 的 Host（防 DNS rebinding）", async () => {
    const app = createApp();
    const response = await app.request(`${BASE}/api/system`, {
      headers: { Host: "evil.example.com" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "forbidden_host" });
  });

  it("允许 loopback Origin 与本机调用", async () => {
    const app = createApp();
    const devOrigin = await request(app, "/api/system", {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(devOrigin.status).toBe(200);

    const noOrigin = await request(app, "/api/system");
    expect(noOrigin.status).toBe(200);
  });

  it("超限请求体返回 413", async () => {
    const app = createApp();
    const response = await request(app, "/api/capabilities/test.ping", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(5 * 1024 * 1024),
      },
      body: "{}",
    });
    expect(response.status).toBe(413);
  });

  it("无 Content-Length 时按实际体积限制", async () => {
    const app = createApp();
    const chunk = new Uint8Array(64 * 1024).fill(120);
    const limit = 4 * 1024 * 1024;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > limit) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        sent += chunk.byteLength;
      },
    });
    const response = await app.request(
      new Request(`${BASE}/api/capabilities/test.ping`, {
        method: "POST",
        headers: {
          ...LOCAL_HEADERS,
          "Content-Type": "application/json",
        },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "request_too_large" });
  });
});

const CONFIRM_HEADERS = {
  Origin: "http://127.0.0.1:3456",
  "Sec-Fetch-Site": "same-origin",
  "Content-Type": "application/json",
} as const;

describe("createHttpApp side_effect 确认令牌", () => {
  it("side_effect 能力必须携带绑定该能力的 confirmToken", async () => {
    const app = createApp();

    const missing = await request(app, "/api/capabilities/test.side_effect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(missing.status).toBe(403);
    expect(await missing.json()).toMatchObject({ error: "confirmation_required" });

    const issued = await request(app, "/api/confirmations", {
      method: "POST",
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({ capabilityId: "test.side_effect" }),
    });
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()) as { token: string };
    expect(token).toBeTruthy();

    const ok = await request(app, "/api/capabilities/test.side_effect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken: token, foo: 1 }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ pong: "test.side_effect" });

    const replay = await request(app, "/api/capabilities/test.side_effect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken: token }),
    });
    expect(replay.status).toBe(403);
  });

  it("拒绝非浏览器同源签发与能力错配令牌", async () => {
    const app = createApp();

    const noBrowser = await request(app, "/api/confirmations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capabilityId: "test.side_effect" }),
    });
    expect(noBrowser.status).toBe(403);

    const wrongCapability = await request(app, "/api/confirmations", {
      method: "POST",
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({ capabilityId: "test.ping" }),
    });
    expect(wrongCapability.status).toBe(400);

    const issued = await request(app, "/api/confirmations", {
      method: "POST",
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({ capabilityId: "test.side_effect" }),
    });
    const { token } = (await issued.json()) as { token: string };
    const cross = await request(app, "/api/capabilities/test.side_effect_b", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmToken: token }),
    });
    expect(cross.status).toBe(403);
  });

  it("未配置 confirmations 时 side_effect 一律拒绝", async () => {
    const app = createApp(undefined, false);
    const issued = await request(app, "/api/confirmations", {
      method: "POST",
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({ capabilityId: "test.side_effect" }),
    });
    expect(issued.status).toBe(503);

    const response = await request(app, "/api/capabilities/test.side_effect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });

  it("read 能力不受确认令牌影响", async () => {
    const app = createApp(undefined, false);
    const response = await request(app, "/api/capabilities/test.ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(200);
  });
});

describe("createHttpApp 静态托管", () => {
  it("webDist 存在时托管前端并回退 index.html", async () => {
    const webDist = await mkdtemp(join(tmpdir(), "freestyle-web-"));
    tempDirs.push(webDist);
    await writeFile(join(webDist, "index.html"), "<html>app</html>");
    await writeFile(join(webDist, "asset.txt"), "static-asset");

    const app = createApp(webDist);

    const root = await request(app, "/");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("app");

    const asset = await request(app, "/asset.txt");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("static-asset");

    const spa = await request(app, "/some/route");
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain("app");

    const missingApi = await request(app, "/api/nope");
    expect(missingApi.status).toBe(404);
    expect(await missingApi.json()).toMatchObject({ error: "not_found" });
  });
});

describe("createHttpApp 设置路由与未捕获异常诊断", () => {
  it("空目录与旧版配置下 GET /api/settings、profile.get、history.list、wardrobe.items.list 均返回 200", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "freestyle-http-home-"));
    tempDirs.push(homeDir);
    await writeFile(
      join(homeDir, "secrets.json"),
      JSON.stringify({
        version: 1,
        defaults: {},
        providers: {
          google: {
            id: "google",
            kind: "image",
            label: "Gemini",
            baseURL: "https://generativelanguage.googleapis.com/v1beta",
            model: "gemini-2.5-flash-image",
            flavor: "gemini",
            quality: "",
            aspectRatio: "",
          },
        },
      }),
    );

    const loaded = loadConfig({ homeDir });
    const settings = createProviderStore({ homeDir, config: loaded.config, env: {} });
    const capRegistry = {
      list: () => [
        { id: "profile.get", risk: "read" },
        { id: "history.list", risk: "read" },
        { id: "wardrobe.items.list", risk: "read" },
      ],
      get: (id: string) =>
        ({
          "profile.get": { id: "profile.get", risk: "read" },
          "history.list": { id: "history.list", risk: "read" },
          "wardrobe.items.list": { id: "wardrobe.items.list", risk: "read" },
        })[id] as never,
      call: async (id: string) => {
        if (id === "profile.get") {
          return {};
        }
        if (id === "history.list") {
          return { purchases: [], feedback: [] };
        }
        if (id === "wardrobe.items.list") {
          return { items: [] };
        }
        throw new Error(`unexpected:${id}`);
      },
    } as unknown as CapabilityRegistry;

    const app = createHttpApp({
      registry: capRegistry,
      modules: [],
      packs: [],
      ctx,
      settings,
      confirmations: createConfirmationIssuer(),
    });

    const settingsRes = await request(app, "/api/settings");
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as { providers: Array<{ id: string }> };
    expect(settingsBody.providers.map((p) => p.id)).toEqual(["google"]);

    const providersRes = await request(app, "/api/settings/providers");
    expect(providersRes.status).toBe(200);

    for (const id of ["profile.get", "history.list", "wardrobe.items.list"]) {
      const res = await request(app, `/api/capabilities/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(200);
    }
  });

  it("未捕获异常时记录结构化错误日志并返回 JSON 500 诊断信息", async () => {
    const errors: Array<{ message: string; detail?: unknown }> = [];
    const logger: Logger = {
      info: () => undefined,
      warn: () => undefined,
      error: (message, detail) => errors.push({ message, detail }),
    };
    const app = createHttpApp({
      registry,
      modules: [],
      packs: [],
      ctx,
      assets: {
        put: async () => {
          throw new Error("unused");
        },
        get: async () => {
          throw new Error("disk_io_boom");
        },
      },
      logger,
    });

    const res = await request(app, "/api/assets/broken-id");
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; message: string; path: string };
    expect(body.error).toBe("internal_error");
    expect(body.message).toContain("disk_io_boom");
    expect(body.path).toBe("/api/assets/broken-id");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toBe("http_unhandled_error");
  });
});
