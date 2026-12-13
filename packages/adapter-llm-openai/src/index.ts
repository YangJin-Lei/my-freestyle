import type { AssetStore, HttpClient, LLMMessage, LLMProvider, z } from "@freestyle/core";

export const DEFAULT_OPENAI_LLM_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_OPENAI_LLM_MODEL = "gpt-4.1-mini";

export type LLMImageInput =
  | string
  | {
      readonly kind: "data_url";
      readonly url: string;
      readonly detail?: "low" | "high" | "auto";
    }
  | {
      readonly kind: "url";
      readonly url: string;
      readonly detail?: "low" | "high" | "auto";
    }
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly mime: string;
      readonly detail?: "low" | "high" | "auto";
    }
  | {
      readonly kind: "asset";
      readonly assetId: string;
      readonly detail?: "low" | "high" | "auto";
    };

export type OpenAIMultimodalPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly image: LLMImageInput }
  | {
      readonly type: "image_url";
      readonly image_url: { readonly url: string; readonly detail?: "low" | "high" | "auto" };
    };

export interface OpenAIMultimodalMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string | readonly OpenAIMultimodalPart[];
}

export interface LLMUsageMetrics {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly cachedPromptTokens: number;
  readonly uncachedPromptTokens: number;
  readonly cacheHitRate: number;
}

export interface OpenAILLMCompletionOptions {
  readonly temperature?: number;
  readonly model?: string;
  readonly maxTokens?: number;
  readonly responseFormat?: "text" | "json_object";
  readonly images?: readonly LLMImageInput[];
  readonly promptCacheKey?: string;
  readonly enablePromptCacheKey?: boolean;
  readonly onUsage?: (usage: LLMUsageMetrics) => void;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface OpenAILLMProviderOptions {
  readonly id?: string;
  readonly label?: string;
  readonly baseURL?: string;
  readonly model?: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly maxTokens?: number;
  readonly defaultTemperature?: number;
  readonly dataLeavesDevice?: boolean;
  readonly enablePromptCacheKey?: boolean;
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly fetch?: typeof fetch;
  readonly http?: HttpClient;
  readonly assets?: AssetStore;
}

export type OpenAILLMErrorCode =
  | "rate_limit"
  | "server_error"
  | "auth_error"
  | "bad_request"
  | "empty_response"
  | "invalid_json"
  | "schema_validation_failed"
  | "invalid_image"
  | "timeout"
  | "transport_error";

export interface OpenAILLMErrorInit {
  readonly code: OpenAILLMErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly detail?: string;
}

/**
 * OpenAI 兼容 LLM 适配器的结构化错误，对 API Key 与图片 base64 做脱敏处理。
 */
export class OpenAILLMError extends Error {
  readonly code: OpenAILLMErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly detail?: string;

  constructor(init: OpenAILLMErrorInit) {
    const suffix = [init.status !== undefined ? String(init.status) : undefined, init.detail]
      .filter(Boolean)
      .join(":");
    super(suffix ? `llm_openai_error:${init.code}:${suffix}` : `llm_openai_error:${init.code}`);
    this.name = "OpenAILLMError";
    this.code = init.code;
    this.status = init.status;
    this.retryable = init.retryable;
    this.detail = init.detail;
  }
}

export interface OpenAILLMCompletionResult<T = string> {
  readonly data: T;
  readonly usage?: LLMUsageMetrics;
}

export interface OpenAILLMTextResult {
  readonly text: string;
  readonly usage?: LLMUsageMetrics;
}

export interface OpenAILLMProvider extends LLMProvider {
  readonly label?: string;
  readonly model: string;
  readonly lastUsage?: LLMUsageMetrics;
  complete(messages: readonly LLMMessage[], options?: OpenAILLMCompletionOptions): Promise<string>;
  completeWithUsage(
    messages: readonly (LLMMessage | OpenAIMultimodalMessage)[],
    options?: OpenAILLMCompletionOptions,
  ): Promise<OpenAILLMTextResult>;
  completeMultimodal(
    messages: readonly OpenAIMultimodalMessage[],
    options?: OpenAILLMCompletionOptions,
  ): Promise<string>;
  completeJson<S extends z.ZodTypeAny>(
    messages: readonly (LLMMessage | OpenAIMultimodalMessage)[],
    schema: S,
    options?: OpenAILLMCompletionOptions,
  ): Promise<z.infer<S>>;
  completeJsonWithUsage<S extends z.ZodTypeAny>(
    messages: readonly (LLMMessage | OpenAIMultimodalMessage)[],
    schema: S,
    options?: OpenAILLMCompletionOptions,
  ): Promise<OpenAILLMCompletionResult<z.infer<S>>>;
}

interface ChatCompletionUsage {
  readonly prompt_tokens?: number;
  readonly completion_tokens?: number;
  readonly total_tokens?: number;
  readonly prompt_tokens_details?: {
    readonly cached_tokens?: number;
  };
  readonly prompt_cache_hit_tokens?: number;
  readonly prompt_cache_miss_tokens?: number;
}

interface ChatCompletionResponse {
  readonly choices?: readonly {
    readonly message?: {
      readonly content?: string | readonly { readonly type?: string; readonly text?: string }[];
    };
  }[];
  readonly usage?: ChatCompletionUsage;
  readonly error?: { readonly message?: string; readonly code?: string | number } | string;
  readonly message?: string;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function extractUsageMetrics(
  body: ChatCompletionResponse | undefined,
): LLMUsageMetrics | undefined {
  const usage = body?.usage;
  if (!usage || typeof usage !== "object") {
    return undefined;
  }

  const promptTokens = nonNegativeNumber(usage.prompt_tokens) ?? 0;
  const completionTokens = nonNegativeNumber(usage.completion_tokens) ?? 0;
  const totalTokens = nonNegativeNumber(usage.total_tokens) ?? promptTokens + completionTokens;
  const cachedPromptTokens =
    nonNegativeNumber(usage.prompt_tokens_details?.cached_tokens) ??
    nonNegativeNumber(usage.prompt_cache_hit_tokens) ??
    0;
  const uncachedPromptTokens =
    nonNegativeNumber(usage.prompt_cache_miss_tokens) ??
    Math.max(0, promptTokens - cachedPromptTokens);
  const cacheHitRate = promptTokens > 0 ? Math.min(1, cachedPromptTokens / promptTokens) : 0;

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cachedPromptTokens,
    uncachedPromptTokens,
    cacheHitRate,
  };
}

function sanitizeText(text: string | undefined, apiKey: string): string | undefined {
  if (!text) {
    return undefined;
  }
  let cleaned = text.trim();
  if (!cleaned) {
    return undefined;
  }
  if (apiKey) {
    cleaned = cleaned.split(apiKey).join("[REDACTED]");
  }
  cleaned = cleaned.replace(/data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, "[IMAGE_DATA]");
  cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  return cleaned.length > 300 ? `${cleaned.slice(0, 300)}...` : cleaned;
}

/**
 * 容错提取 LLM 响应中的 JSON 文本：
 * 1) 直接解析；2) 剥离 ```json ... ``` Markdown 代码块；3) 截取首个完整 {...} 或 [...] 片段。
 */
export function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new OpenAILLMError({ code: "invalid_json", retryable: true, detail: "empty_text" });
  }

  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    // 继续尝试代码块与边界提取
  }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    const inside = fenceMatch[1].trim();
    try {
      JSON.parse(inside);
      return inside;
    } catch {
      // 若代码块内部仍夹杂前后缀说明，继续走括号匹配
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const firstBracket = trimmed.indexOf("[");
  let start = -1;
  if (firstBrace >= 0 && firstBracket >= 0) {
    start = Math.min(firstBrace, firstBracket);
  } else {
    start = Math.max(firstBrace, firstBracket);
  }
  if (start < 0) {
    throw new OpenAILLMError({
      code: "invalid_json",
      retryable: true,
      detail: "json_delimiter_not_found",
    });
  }

  const openChar = trimmed[start];
  const closeChar = openChar === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        const candidate = trimmed.slice(start, i + 1);
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          throw new OpenAILLMError({
            code: "invalid_json",
            retryable: true,
            detail: "json_parse_failed",
          });
        }
      }
    }
  }

  throw new OpenAILLMError({
    code: "invalid_json",
    retryable: true,
    detail: "json_unterminated",
  });
}

export function parseStructuredJson<S extends z.ZodTypeAny>(raw: string, schema: S): z.infer<S> {
  const jsonText = extractJsonText(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new OpenAILLMError({
      code: "invalid_json",
      retryable: true,
      detail: "json_parse_failed",
    });
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 4)
      .map((issue) => `${issue.path.join(".") || "$"}:${issue.message}`)
      .join("; ");
    throw new OpenAILLMError({
      code: "schema_validation_failed",
      retryable: true,
      detail: issues || "schema_mismatch",
    });
  }
  return result.data;
}

async function resolveImagePart(
  input: LLMImageInput,
  assets: AssetStore | undefined,
): Promise<{
  readonly type: "image_url";
  readonly image_url: { readonly url: string; readonly detail?: "low" | "high" | "auto" };
}> {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.startsWith("data:image/") || /^https?:\/\//i.test(trimmed)) {
      return { type: "image_url", image_url: { url: trimmed } };
    }
    if (assets) {
      const asset = await assets.get(trimmed);
      if (asset) {
        const b64 = Buffer.from(asset.bytes).toString("base64");
        return {
          type: "image_url",
          image_url: { url: `data:${asset.info.mime};base64,${b64}` },
        };
      }
    }
    throw new OpenAILLMError({
      code: "invalid_image",
      retryable: false,
      detail: "unsupported_image_string",
    });
  }

  if (input.kind === "data_url" || input.kind === "url") {
    return {
      type: "image_url",
      image_url: {
        url: input.url,
        ...(input.detail ? { detail: input.detail } : {}),
      },
    };
  }

  if (input.kind === "bytes") {
    if (!input.mime.startsWith("image/") || input.bytes.byteLength === 0) {
      throw new OpenAILLMError({
        code: "invalid_image",
        retryable: false,
        detail: "invalid_image_bytes",
      });
    }
    const b64 = Buffer.from(input.bytes).toString("base64");
    return {
      type: "image_url",
      image_url: {
        url: `data:${input.mime};base64,${b64}`,
        ...(input.detail ? { detail: input.detail } : {}),
      },
    };
  }

  if (!assets) {
    throw new OpenAILLMError({
      code: "invalid_image",
      retryable: false,
      detail: `asset_store_missing:${input.assetId}`,
    });
  }
  const stored = await assets.get(input.assetId);
  if (!stored) {
    throw new OpenAILLMError({
      code: "invalid_image",
      retryable: false,
      detail: `asset_not_found:${input.assetId}`,
    });
  }
  const b64 = Buffer.from(stored.bytes).toString("base64");
  return {
    type: "image_url",
    image_url: {
      url: `data:${stored.info.mime};base64,${b64}`,
      ...(input.detail ? { detail: input.detail } : {}),
    },
  };
}

async function encodeMessages(
  messages: readonly OpenAIMultimodalMessage[],
  images: readonly LLMImageInput[] | undefined,
  assets: AssetStore | undefined,
): Promise<Array<Record<string, unknown>>> {
  const encoded: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (typeof message.content === "string") {
      encoded.push({ role: message.role, content: message.content });
      continue;
    }
    const parts: Array<Record<string, unknown>> = [];
    for (const part of message.content) {
      if (part.type === "text") {
        parts.push({ type: "text", text: part.text });
      } else if (part.type === "image_url") {
        parts.push({ type: "image_url", image_url: part.image_url });
      } else {
        parts.push(await resolveImagePart(part.image, assets));
      }
    }
    encoded.push({ role: message.role, content: parts });
  }

  if (images && images.length > 0) {
    const resolvedImages = await Promise.all(
      images.map((image) => resolveImagePart(image, assets)),
    );
    let targetIndex = -1;
    for (let i = encoded.length - 1; i >= 0; i -= 1) {
      if (encoded[i]?.role === "user") {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex < 0) {
      encoded.push({ role: "user", content: resolvedImages });
    } else {
      const target = encoded[targetIndex];
      const existingContent = target?.content;
      const parts: Array<Record<string, unknown>> =
        typeof existingContent === "string"
          ? [{ type: "text", text: existingContent }]
          : Array.isArray(existingContent)
            ? [...(existingContent as Array<Record<string, unknown>>)]
            : [];
      parts.push(...resolvedImages);
      encoded[targetIndex] = { ...target, content: parts };
    }
  }

  return encoded;
}

function classifyHttpError(
  status: number,
  body: ChatCompletionResponse | undefined,
  apiKey: string,
): OpenAILLMError {
  const raw =
    typeof body?.error === "string"
      ? body.error
      : typeof body?.error === "object" && body.error
        ? body.error.message
        : body?.message;
  const detail = sanitizeText(raw, apiKey) ?? "unknown";

  if (status === 429) {
    return new OpenAILLMError({ code: "rate_limit", status, retryable: true, detail });
  }
  if (status >= 500 && status < 600) {
    return new OpenAILLMError({ code: "server_error", status, retryable: true, detail });
  }
  if (status === 401 || status === 403) {
    return new OpenAILLMError({ code: "auth_error", status, retryable: false, detail });
  }
  return new OpenAILLMError({ code: "bad_request", status, retryable: false, detail });
}

function extractTextContent(body: ChatCompletionResponse | undefined): string {
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new OpenAILLMError({ code: "empty_response", retryable: true, detail: "blank_text" });
    }
    return trimmed;
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
    if (joined) {
      return joined;
    }
  }
  throw new OpenAILLMError({ code: "empty_response", retryable: true, detail: "missing_choices" });
}

export function createOpenAILLMProvider(options: OpenAILLMProviderOptions): OpenAILLMProvider {
  const id = options.id ?? "openai-llm";
  const model = options.model?.trim() || DEFAULT_OPENAI_LLM_MODEL;
  const endpoint = (options.baseURL?.trim() || DEFAULT_OPENAI_LLM_BASE_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 60_000;
  const dataLeavesDevice = options.dataLeavesDevice ?? true;
  let lastUsage: LLMUsageMetrics | undefined;

  async function postChat(
    payload: Record<string, unknown>,
  ): Promise<{ status: number; text: string }> {
    const url = `${endpoint}/chat/completions`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiKey}`,
    };
    const body = JSON.stringify(payload);

    if (options.http) {
      const http = options.http;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const response = await Promise.race([
          http.request({ method: "POST", url, headers, body }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(
                new OpenAILLMError({
                  code: "timeout",
                  retryable: true,
                  detail: `${timeoutMs}ms`,
                }),
              );
            }, timeoutMs);
          }),
        ]);
        return { status: response.status, text: response.body };
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    }

    if (options.fetch) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await options.fetch(url, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
        });
        return { status: response.status, text: await response.text() };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new OpenAILLMError({
            code: "timeout",
            retryable: true,
            detail: `${timeoutMs}ms`,
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }

    throw new OpenAILLMError({
      code: "transport_error",
      retryable: false,
      detail: "http_client_or_audited_fetch_required",
    });
  }

  async function completeWithUsage(
    messages: readonly (LLMMessage | OpenAIMultimodalMessage)[],
    callOptions?: OpenAILLMCompletionOptions,
  ): Promise<OpenAILLMTextResult> {
    const encodedMessages = await encodeMessages(messages, callOptions?.images, options.assets);
    const activeModel = callOptions?.model?.trim() || model;
    const temperature = callOptions?.temperature ?? options.defaultTemperature;
    const maxTokens = callOptions?.maxTokens ?? options.maxTokens;
    const trimmedCacheKey = callOptions?.promptCacheKey?.trim();
    const allowCacheKey =
      callOptions?.enablePromptCacheKey !== false && options.enablePromptCacheKey !== false;

    const payload: Record<string, unknown> = {
      ...options.extra,
      ...callOptions?.extra,
      model: activeModel,
      messages: encodedMessages,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
      ...(callOptions?.responseFormat === "json_object"
        ? { response_format: { type: "json_object" } }
        : {}),
      ...(trimmedCacheKey && allowCacheKey ? { prompt_cache_key: trimmedCacheKey } : {}),
    };

    let status: number;
    let text: string;
    try {
      ({ status, text } = await postChat(payload));
    } catch (error) {
      if (error instanceof OpenAILLMError) {
        throw error;
      }
      throw new OpenAILLMError({
        code: "transport_error",
        retryable: true,
        detail: sanitizeText(
          error instanceof Error ? error.message : String(error),
          options.apiKey,
        ),
      });
    }

    let body: ChatCompletionResponse | undefined;
    try {
      body = text ? (JSON.parse(text) as ChatCompletionResponse) : undefined;
    } catch {
      body = { message: text };
    }

    if (status < 200 || status >= 300) {
      throw classifyHttpError(status, body, options.apiKey);
    }
    if (body?.error) {
      throw classifyHttpError(status, body, options.apiKey);
    }

    const extracted = extractTextContent(body);
    const usage = extractUsageMetrics(body);
    lastUsage = usage;
    if (usage) {
      callOptions?.onUsage?.(usage);
    }
    return { text: extracted, usage };
  }

  async function completeMultimodal(
    messages: readonly OpenAIMultimodalMessage[],
    callOptions?: OpenAILLMCompletionOptions,
  ): Promise<string> {
    const result = await completeWithUsage(messages, callOptions);
    return result.text;
  }

  async function complete(
    messages: readonly LLMMessage[],
    callOptions?: OpenAILLMCompletionOptions,
  ): Promise<string> {
    return completeMultimodal(messages, callOptions);
  }

  async function completeJsonWithUsage<S extends z.ZodTypeAny>(
    messages: readonly (LLMMessage | OpenAIMultimodalMessage)[],
    schema: S,
    callOptions?: OpenAILLMCompletionOptions,
  ): Promise<OpenAILLMCompletionResult<z.infer<S>>> {
    const result = await completeWithUsage(messages, {
      ...callOptions,
      responseFormat: callOptions?.responseFormat ?? "json_object",
    });
    return { data: parseStructuredJson(result.text, schema), usage: result.usage };
  }

  async function completeJson<S extends z.ZodTypeAny>(
    messages: readonly (LLMMessage | OpenAIMultimodalMessage)[],
    schema: S,
    callOptions?: OpenAILLMCompletionOptions,
  ): Promise<z.infer<S>> {
    const result = await completeJsonWithUsage(messages, schema, callOptions);
    return result.data;
  }

  return {
    id,
    label: options.label,
    model,
    dataLeavesDevice,
    get lastUsage() {
      return lastUsage;
    },
    complete,
    completeWithUsage,
    completeMultimodal,
    completeJson,
    completeJsonWithUsage,
  };
}
