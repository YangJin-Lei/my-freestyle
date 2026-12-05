import type { CapabilityDescriptor, CapabilityRegistry, Ctx } from "@freestyle/core";
import type { ModuleInfo, PackInfo } from "@freestyle/platform";
import { Hono } from "hono";

export interface HttpDeps {
  readonly registry: CapabilityRegistry;
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly ctx: Ctx;
}

export interface SystemInfo {
  readonly modules: readonly ModuleInfo[];
  readonly packs: readonly PackInfo[];
  readonly capabilities: readonly CapabilityDescriptor[];
}

export function createHttpApp(deps: HttpDeps): Hono {
  const app = new Hono();

  app.get("/healthz", (c) => c.json({ ok: true }));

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
