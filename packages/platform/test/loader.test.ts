import type { Logger, Repository } from "@freestyle/core";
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

const fakeRepository: Repository = {
  all: async () => [],
  get: async () => undefined,
  run: async () => undefined,
  transaction: async (work) => work(fakeRepository),
};

function repositoryModule(storage?: { tablePrefix: string }) {
  return defineModule({
    manifest: {
      kind: "module",
      id: "test_repository",
      version: "0.0.0",
      apiVersion: "1",
      requires: { ports: ["Repository"], optionalPorts: [], capabilities: [] },
      events: { subscribes: [], publishes: [] },
      storage,
    },
    register() {
      return undefined;
    },
  });
}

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

describe("loadModules 端口注入", () => {
  it("模块可以读取已注册端口", () => {
    let received: unknown;
    const module = defineModule({
      manifest: {
        kind: "module",
        id: "test_port",
        version: "0.0.0",
        apiVersion: "1",
        requires: { ports: ["Thing"], optionalPorts: [], capabilities: [] },
        events: { subscribes: [], publishes: [] },
      },
      register(registrar) {
        received = registrar.ports.get("Thing");
      },
    });

    loadModules({
      modules: [module],
      packs: [],
      ports: { Thing: { value: 1 } },
      logger: silentLogger,
    });

    expect(received).toEqual({ value: 1 });
  });

  it("未注册的可选端口返回 undefined", () => {
    let received: unknown = "unset";
    const module = defineModule({
      manifest: {
        kind: "module",
        id: "test_optional_port",
        version: "0.0.0",
        apiVersion: "1",
        requires: { ports: [], optionalPorts: ["Missing"], capabilities: [] },
        events: { subscribes: [], publishes: [] },
      },
      register(registrar) {
        received = registrar.ports.get("Missing");
      },
    });

    loadModules({ modules: [module], packs: [], logger: silentLogger });
    expect(received).toBeUndefined();
  });
});

describe("loadModules 仓储注入", () => {
  it("按模块声明创建模块级仓储", () => {
    const calls: { moduleId: string; tablePrefix: string }[] = [];
    let received: Repository | undefined;

    const module = defineModule({
      manifest: {
        kind: "module",
        id: "test_repository",
        version: "0.0.0",
        apiVersion: "1",
        requires: { ports: ["Repository"], optionalPorts: [], capabilities: [] },
        events: { subscribes: [], publishes: [] },
        storage: { tablePrefix: "test_" },
      },
      register(registrar) {
        received = registrar.repository;
      },
    });

    loadModules({
      modules: [module],
      packs: [],
      availablePorts: ["Repository"],
      createRepository: (moduleId, tablePrefix) => {
        calls.push({ moduleId, tablePrefix });
        return fakeRepository;
      },
      logger: silentLogger,
    });

    expect(calls).toEqual([{ moduleId: "test_repository", tablePrefix: "test_" }]);
    expect(received).toBe(fakeRepository);
  });

  it("声明 Repository 但缺少 storage 时拒绝启动", () => {
    expect(() =>
      loadModules({
        modules: [repositoryModule()],
        packs: [],
        availablePorts: ["Repository"],
        createRepository: () => fakeRepository,
        logger: silentLogger,
      }),
    ).toThrow(/module_storage_missing:test_repository/);
  });

  it("缺少仓储工厂时拒绝启动", () => {
    expect(() =>
      loadModules({
        modules: [repositoryModule({ tablePrefix: "test_" })],
        packs: [],
        availablePorts: ["Repository"],
        logger: silentLogger,
      }),
    ).toThrow(/repository_factory_missing:test_repository/);
  });
});
