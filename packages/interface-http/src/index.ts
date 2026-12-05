import type { AssetStore, CapabilityDescriptor, CapabilityRegistry, Ctx } from "@freestyle/core";
import type { ModuleInfo, PackInfo } from "@freestyle/platform";
import { Hono } from "hono";

export interface HttpDeps {
  readonly registry: CapabilityRegistry;
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly ctx: Ctx;
  readonly assets?: AssetStore;
}

export interface SystemInfo {
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly capabilities: readonly CapabilityDescriptor[];
}

export function createHttpApp(deps: HttpDeps): Hono {
  const app = new Hono();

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
    const body = stored.bytes.buffer.slice(
      stored.bytes.byteOffset,
      stored.bytes.byteOffset + stored.bytes.byteLength,
    ) as ArrayBuffer;
    return c.body(body, 200, {
      "Content-Type": stored.info.mime,
      "Cache-Control": "public, max-age=31536000, immutable",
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

  app.post("/api/capabilities/:id", async (c) => {
    const id = c.req.param("id");
    const capability = deps.registry.get(id);
    if (!capability) {
      return c.json({ error: "capability_not_found", id }, 404);
    }

    let input: unknown;
    try {
      input = await c.req.json();
    } catch {
      input = undefined;
    }

    try {
      const output = await deps.registry.call(id, input, deps.ctx);
      return c.json(output as Record<string, unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: "capability_failed", id, message }, 400);
    }
  });

  return app;
}
