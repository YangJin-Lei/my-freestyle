import { timingSafeEqual } from "node:crypto";
import type {
  AssetStore,
  CapabilityDescriptor,
  CapabilityRegistry,
  Ctx,
  Logger,
} from "@freestyle/core";
import {
  type ConfirmationIssuer,
  type ModuleInfo,
  type PackInfo,
  ProviderKindSchema,
  type ProviderStore,
  SaveProviderInputSchema,
} from "@freestyle/platform";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

export interface HttpDeps {
  readonly registry: CapabilityRegistry;
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly ctx: Ctx;
  readonly assets?: AssetStore;
  readonly settings?: ProviderStore;
  readonly confirmations?: ConfirmationIssuer;
  readonly evalConfirmationKey?: string;
  readonly logger?: Logger;
  readonly webDist?: string;
}

export interface SystemInfo {
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly capabilities: readonly CapabilityDescriptor[];
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[?::1\]?)(:\d+)?$/i;
const MAX_ASSET_BODY_BYTES = 30 * 1024 * 1024;
const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;

function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/") || path === "/healthz";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 仅接受浏览器同源/同站 POST，降低 Agent 自签确认令牌的成功率。 */
function isBrowserConfirmationRequest(c: {
  req: { header: (name: string) => string | undefined };
}): boolean {
  const origin = c.req.header("origin");
  if (origin === undefined) {
    return false;
  }
  try {
    if (!LOOPBACK_HOST.test(new URL(origin).host)) {
      return false;
    }
  } catch {
    return false;
  }
  const site = (c.req.header("sec-fetch-site") ?? "").toLowerCase();
  return site === "same-origin" || site === "same-site";
}

function isEvalConfirmation(authorization: string | undefined, key: string | undefined): boolean {
  if (!key || key.length < 32 || !authorization?.startsWith("Bearer ")) return false;
  const expected = Buffer.from(key);
  const provided = Buffer.from(authorization.slice(7));
  return expected.length === provided.length && timingSafeEqual(provided, expected);
}

export function createHttpApp(deps: HttpDeps): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    const detail = {
      method: c.req.method,
      path: c.req.path,
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
    if (deps.logger) {
      deps.logger.error("http_unhandled_error", detail);
    } else {
      console.error("[http] unhandled error", detail);
    }
    return c.json(
      {
        error: "internal_error",
        message: messageOf(error),
        path: c.req.path,
        ...(process.env.NODE_ENV === "production" ? {} : { stack: error.stack }),
      },
      500,
    );
  });

  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    if (!LOOPBACK_HOST.test(host)) {
      return c.json({ error: "forbidden_host" }, 403);
    }
    const origin = c.req.header("origin");
    if (origin !== undefined) {
      try {
        if (!LOOPBACK_HOST.test(new URL(origin).host)) {
          return c.json({ error: "forbidden_origin" }, 403);
        }
      } catch {
        return c.json({ error: "forbidden_origin" }, 403);
      }
    }
    await next();
  });

  app.use("/api/*", async (c, next) => {
    const limit = c.req.path === "/api/assets" ? MAX_ASSET_BODY_BYTES : MAX_JSON_BODY_BYTES;
    return bodyLimit({
      maxSize: limit,
      onError: (ctx) => ctx.json({ error: "request_too_large", limit }, 413),
    })(c, next);
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  app.post("/api/assets", async (c) => {
    if (!deps.assets) {
      return c.json({ error: "assets_unavailable" }, 503);
    }

    let file: File | undefined;
    try {
      const form = await c.req.parseBody();
      const entry = form.file;
      file = entry instanceof File ? entry : undefined;
    } catch {
      return c.json({ error: "asset_body_invalid" }, 400);
    }

    if (!file) {
      return c.json({ error: "asset_file_missing" }, 400);
    }
    if (!file.type.startsWith("image/")) {
      return c.json({ error: "asset_mime_invalid", mime: file.type }, 400);
    }

    try {
      const info = await deps.assets.put(new Uint8Array(await file.arrayBuffer()), file.type);
      return c.json(info, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: "asset_upload_failed", message }, 400);
    }
  });

  app.get("/api/assets/:id", async (c) => {
    if (!deps.assets) {
      return c.json({ error: "assets_unavailable" }, 503);
    }
    const stored = await deps.assets.get(c.req.param("id"));
    if (!stored) {
      return c.json({ error: "asset_not_found" }, 404);
    }
    const bytes = stored.bytes;
    const video = stored.info.mime === "video/mp4" || stored.info.mime === "video/webm";
    const range = video ? c.req.header("Range") : undefined;
    const headers = {
      "Content-Type": stored.info.mime,
      "Cache-Control": "public, max-age=31536000, immutable",
      ...(video ? { "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff" } : {}),
    };
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
      const size = bytes.byteLength;
      const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
      const end = match?.[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (!match || (!match[1] && !match[2]) || start > end || !Number.isSafeInteger(start)) {
        return c.body(null, 416, { ...headers, "Content-Range": `bytes */${size}` });
      }
      return c.body(bytes.slice(start, end + 1), 206, {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": String(end - start + 1),
      });
    }
    const body = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    return c.body(body, 200, {
      ...headers,
      ...(video ? { "Content-Length": String(bytes.byteLength) } : {}),
    });
  });

  app.get("/api/system", (c) => {
    const body: SystemInfo = {
      modules: deps.modules,
      packs: deps.packs,
      capabilities: deps.registry.list(),
    };
    return c.json(body);
  });

  const handleListSettings = (c: { json: (data: unknown, status?: 500 | 503) => Response }) => {
    if (!deps.settings) {
      return c.json({ error: "settings_unavailable" }, 503);
    }
    try {
      return c.json({ providers: deps.settings.list() });
    } catch (error) {
      deps.logger?.error("settings_list_failed", error);
      return c.json({ error: "settings_list_failed", message: messageOf(error) }, 500);
    }
  };

  app.get("/api/settings", (c) => handleListSettings(c));
  app.get("/api/settings/providers", (c) => handleListSettings(c));

  app.put("/api/settings/providers/:id", async (c) => {
    if (!deps.settings) {
      return c.json({ error: "settings_unavailable" }, 503);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "settings_body_invalid" }, 400);
    }
    const parsed = SaveProviderInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "settings_body_invalid", message: parsed.error.message }, 400);
    }
    try {
      const providers = await deps.settings.save({
        id: c.req.param("id"),
        ...parsed.data,
      });
      return c.json({ providers });
    } catch (error) {
      return c.json({ error: "settings_save_failed", message: messageOf(error) }, 400);
    }
  });

  app.delete("/api/settings/providers/:id", async (c) => {
    if (!deps.settings) {
      return c.json({ error: "settings_unavailable" }, 503);
    }
    try {
      const providers = await deps.settings.remove(c.req.param("id"));
      return c.json({ providers });
    } catch (error) {
      return c.json({ error: "settings_remove_failed", message: messageOf(error) }, 400);
    }
  });

  app.post("/api/settings/providers/:id/test", async (c) => {
    if (!deps.settings) {
      return c.json({ error: "settings_unavailable" }, 503);
    }
    try {
      return c.json(await deps.settings.test(c.req.param("id")));
    } catch (error) {
      return c.json({ error: "settings_test_failed", message: messageOf(error) }, 400);
    }
  });

  app.post("/api/settings/default", async (c) => {
    if (!deps.settings) {
      return c.json({ error: "settings_unavailable" }, 503);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "settings_body_invalid" }, 400);
    }
    const record = (body ?? {}) as Record<string, unknown>;
    const kind = ProviderKindSchema.safeParse(record.kind);
    if (!kind.success) {
      return c.json({ error: "settings_body_invalid", message: "kind 无效" }, 400);
    }
    const id = typeof record.id === "string" && record.id ? record.id : undefined;
    try {
      const providers = await deps.settings.setDefault(kind.data, id);
      return c.json({ providers });
    } catch (error) {
      return c.json({ error: "settings_default_failed", message: messageOf(error) }, 400);
    }
  });

  app.post("/api/confirmations", async (c) => {
    if (!deps.confirmations) {
      return c.json({ error: "confirmations_unavailable" }, 503);
    }
    const browser = isBrowserConfirmationRequest(c);
    if (!browser && !isEvalConfirmation(c.req.header("authorization"), deps.evalConfirmationKey)) {
      return c.json({ error: "confirmation_forbidden" }, 403);
    }
    let capabilityId: string | undefined;
    try {
      const body = (await c.req.json()) as unknown;
      if (body && typeof body === "object" && "capabilityId" in body) {
        const value = (body as Record<string, unknown>).capabilityId;
        capabilityId = typeof value === "string" ? value : undefined;
      }
    } catch {
      capabilityId = undefined;
    }
    if (!capabilityId) {
      return c.json({ error: "confirmation_capability_required" }, 400);
    }
    if (!browser && capabilityId !== "preview.generate" && capabilityId !== "preview.derivePose") {
      return c.json({ error: "confirmation_forbidden" }, 403);
    }
    const capability = deps.registry.get(capabilityId);
    if (capability?.risk !== "side_effect") {
      return c.json({ error: "confirmation_capability_invalid", id: capabilityId }, 400);
    }
    try {
      return c.json(deps.confirmations.issue(capabilityId), 201);
    } catch (error) {
      return c.json({ error: "confirmation_issue_failed", message: messageOf(error) }, 400);
    }
  });

  app.post("/api/capabilities/:id", async (c) => {
    const id = c.req.param("id");
    const capability = deps.registry.get(id);
    if (!capability) {
      return c.json({ error: "capability_not_found", id }, 404);
    }

    let input: unknown;
    let confirmToken: string | undefined;
    try {
      const body = (await c.req.json()) as unknown;
      if (body && typeof body === "object" && "confirmToken" in body) {
        const record = body as Record<string, unknown>;
        confirmToken = typeof record.confirmToken === "string" ? record.confirmToken : undefined;
        const { confirmToken: _omit, ...rest } = record;
        input = rest;
      } else {
        input = body;
      }
    } catch {
      input = undefined;
    }

    if (capability.risk === "side_effect") {
      if (!deps.confirmations || !confirmToken || !deps.confirmations.consume(confirmToken, id)) {
        return c.json({ error: "confirmation_required", id }, 403);
      }
    }

    try {
      const output = await deps.registry.call(id, input, deps.ctx);
      return c.json(output as Record<string, unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: "capability_failed", id, message }, 400);
    }
  });

  if (deps.webDist) {
    const root = deps.webDist;
    const staticFiles = serveStatic({ root });
    const indexHtml = serveStatic({ root, path: "index.html" });

    app.use("*", async (c, next) => {
      if ((c.req.method !== "GET" && c.req.method !== "HEAD") || isApiPath(c.req.path)) {
        return next();
      }
      return staticFiles(c, next);
    });

    app.get("*", async (c) => {
      if (isApiPath(c.req.path)) {
        return c.json({ error: "not_found" }, 404);
      }
      const response = await indexHtml(c, async () => undefined);
      return response ?? c.notFound();
    });
  }

  return app;
}
