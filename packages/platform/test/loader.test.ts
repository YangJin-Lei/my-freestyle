import type { Logger } from "@freestyle/core";
import { defineCapability, defineModule, z } from "@freestyle/core";
import { describe, expect, it } from "vitest";
import { loadModules } from "../src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const ping = defineCapability({
  id: "test.ping",
  risk: "read",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  handler: () => ({ ok: true }),
});

const pingModule = defineModule({
  manifest: {
    kind: "module",
    id: "test_ping",
    version: "0.0.0",
    apiVersion: "1",
    requires: { ports: [], optionalPorts: [], capabilities: [] },
    events: { subscribes: [], publishes: [] },
  },
  register(registrar) {
    registrar.capability(ping);
  },
});

describe("loadModules", () => {
  it("注册模块声明的能力", () => {
    const loaded = loadModules({ modules: [pingModule], packs: [], logger: silentLogger });
    expect(loaded.capabilities.list()).toEqual([{ id: "test.ping", risk: "read" }]);
  });

  it("必需能力缺失时拒绝启动", () => {
    const brokenModule = defineModule({
      manifest: {
        kind: "module",
        id: "test_broken",
        version: "0.0.0",
        apiVersion: "1",
        requires: { ports: [], optionalPorts: [], capabilities: ["other.missing"] },
        events: { subscribes: [], publishes: [] },
      },
      register() {
        return undefined;
      },
    });

    expect(() => loadModules({ modules: [brokenModule], packs: [], logger: silentLogger })).toThrow(
      /capability_missing:other\.missing/,
    );
  });
});
