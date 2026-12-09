import { createInterface } from "node:readline";
import { type AnyCapability, type CapabilityRegistry, type Ctx, z } from "@freestyle/core";

export interface McpDeps {
  readonly registry: CapabilityRegistry;
  readonly ctx: Ctx;
  readonly serverName?: string;
  readonly serverVersion?: string;
}

interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: unknown;
}

interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const MCP_PROTOCOL_VERSION = "2024-11-05";
const SUPPORTED_PROTOCOL_VERSIONS = new Set([MCP_PROTOCOL_VERSION, "2025-03-26"]);

const CallToolParamsSchema = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

function inputSchemaOf(capability: AnyCapability): Record<string, unknown> {
  try {
    return z.toJSONSchema(capability.input) as Record<string, unknown>;
  } catch {
    return { type: "object" };
  }
}

function listTools(deps: McpDeps): readonly Record<string, unknown>[] {
  return deps.registry
    .list()
    .filter((descriptor) => descriptor.risk === "read")
    .map((descriptor) => {
      const capability = deps.registry.get(descriptor.id);
      return {
        name: descriptor.id,
        description: descriptor.id,
        inputSchema: capability ? inputSchemaOf(capability) : { type: "object" },
      };
    });
}

async function callTool(
  deps: McpDeps,
  params: unknown,
): Promise<{ content: { type: "text"; text: string }[]; structuredContent?: unknown }> {
  const parsed = CallToolParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new McpError(INVALID_PARAMS, "invalid tools/call params");
  }
  const capability = deps.registry.get(parsed.data.name);
  if (!capability) {
    throw new McpError(METHOD_NOT_FOUND, `unknown tool: ${parsed.data.name}`);
  }
  if (capability.risk !== "read") {
    throw new McpError(INVALID_PARAMS, `tool not exposed via mcp: ${parsed.data.name}`);
  }
  const output = await deps.registry.call(parsed.data.name, parsed.data.arguments ?? {}, deps.ctx);
  return {
    content: [{ type: "text", text: JSON.stringify(output) }],
    structuredContent: output as Record<string, unknown>,
  };
}

class McpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "McpError";
  }
}

async function dispatch(deps: McpDeps, request: JsonRpcRequest): Promise<unknown | undefined> {
  const method = request.method ?? "";
  const params = request.params;

  switch (method) {
    case "initialize": {
      const requested =
        params && typeof params === "object" && "protocolVersion" in params
          ? String((params as Record<string, unknown>).protocolVersion)
          : undefined;
      const protocolVersion =
        requested && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
          ? requested
          : MCP_PROTOCOL_VERSION;
      return {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: {
          name: deps.serverName ?? "my-freestyle",
          version: deps.serverVersion ?? "0.1.0",
        },
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: listTools(deps) };
    case "tools/call":
      return callTool(deps, params);
    case "resources/list":
      return { resources: [] };
    case "prompts/list":
      return { prompts: [] };
    case "logging/setLevel":
      return {};
    default:
      if (method.startsWith("notifications/")) {
        return undefined;
      }
      throw new McpError(METHOD_NOT_FOUND, `method not found: ${method}`);
  }
}

/**
 * 处理单条 JSON-RPC 消息。返回 undefined 表示无需响应（notification）。
 */
export async function handleMcpMessage(
  deps: McpDeps,
  line: string,
): Promise<JsonRpcResponse | undefined> {
  let request: JsonRpcRequest;
  try {
    request = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: PARSE_ERROR, message: "parse error" },
    };
  }
  if (!request || typeof request !== "object" || typeof request.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: request?.id ?? null,
      error: { code: INVALID_REQUEST, message: "invalid request" },
    };
  }

  const isNotification = request.id === undefined;
  try {
    const result = await dispatch(deps, request);
    if (isNotification || result === undefined) {
      return undefined;
    }
    return { jsonrpc: "2.0", id: request.id ?? null, result };
  } catch (error) {
    if (isNotification) {
      return undefined;
    }
    const code = error instanceof McpError ? error.code : INTERNAL_ERROR;
    const message = error instanceof Error ? error.message : String(error);
    return {
      jsonrpc: "2.0",
      id: request.id ?? null,
      error: { code, message },
    };
  }
}

/**
 * 在 stdio 上运行 MCP server（换行分隔的 JSON-RPC）。
 * 日志必须写 stderr，stdout 只承载协议消息。
 */
export function serveMcpStdio(deps: McpDeps): void {
  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line) => {
    void handleMcpMessage(deps, line).then((response) => {
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    });
  });
  rl.on("close", () => {
    process.exit(0);
  });
}
