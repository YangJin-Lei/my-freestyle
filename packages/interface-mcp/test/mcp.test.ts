import type { AnyCapability, CapabilityRegistry, Ctx } from "@freestyle/core";
import { describe, expect, it } from "vitest";
import { handleMcpMessage } from "../src/index";

const ctx: Ctx = {
  call: async () => {
    throw new Error("unused");
  },
  emit: () => undefined,
  now: () => new Date("2026-01-01T00:00:00Z"),
};

function capability(id: string, risk: "read" | "write" | "side_effect", output: unknown) {
  return {
    id,
    risk,
    input: { safeParse: (value: unknown) => ({ success: true, data: value }) },
    output: { safeParse: (value: unknown) => ({ success: true, data: value }) },
    handler: async () => output,
  } as unknown as AnyCapability;
}

const registry = {
  list: () => [
    { id: "profile.get", risk: "read" },
    { id: "history.record", risk: "write" },
    { id: "preview.generate", risk: "side_effect" },
  ],
  get: (id: string) =>
    ({
      "profile.get": capability("profile.get", "read", { body: { heightCm: 170 } }),
      "history.record": capability("history.record", "write", {}),
      "preview.generate": capability("preview.generate", "side_effect", {}),
    })[id],
  call: async (id: string) => (id === "profile.get" ? { body: { heightCm: 170 } } : { called: id }),
} as unknown as CapabilityRegistry;

const deps = { registry, ctx };

describe("handleMcpMessage", () => {
  it("initialize 只协商受支持的协议版本", async () => {
    const supported = await handleMcpMessage(
      deps,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }),
    );
    expect(supported?.result).toMatchObject({
      protocolVersion: "2025-03-26",
      serverInfo: { name: "my-freestyle" },
    });

    const unknown = await handleMcpMessage(
      deps,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2099-01-01" },
      }),
    );
    expect(unknown?.result).toMatchObject({
      protocolVersion: "2024-11-05",
      serverInfo: { name: "my-freestyle" },
    });
  });

  it("tools/list 只暴露 read 级能力", async () => {
    const response = await handleMcpMessage(
      deps,
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    );
    const tools = (response?.result as { tools: { name: string }[] } | undefined)?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toEqual(["profile.get"]);
  });

  it("tools/call 可调用 read 能力并返回结构化结果", async () => {
    const response = await handleMcpMessage(
      deps,
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "profile.get", arguments: {} },
      }),
    );
    const result = response?.result as { structuredContent: unknown };
    expect(result.structuredContent).toEqual({ body: { heightCm: 170 } });
  });

  it("write/side_effect 能力不可通过 MCP 调用", async () => {
    for (const name of ["history.record", "preview.generate"]) {
      const response = await handleMcpMessage(
        deps,
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name, arguments: {} },
        }),
      );
      expect(response?.error?.code).toBe(-32602);
    }
  });

  it("notification 不产生响应，未知方法返回错误", async () => {
    const notification = await handleMcpMessage(
      deps,
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    expect(notification).toBeUndefined();

    const unknown = await handleMcpMessage(
      deps,
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "resources/read" }),
    );
    expect(unknown?.error?.code).toBe(-32601);
  });

  it("非法 JSON 返回 parse error", async () => {
    const response = await handleMcpMessage(deps, "not-json{");
    expect(response?.error?.code).toBe(-32700);
  });
});
