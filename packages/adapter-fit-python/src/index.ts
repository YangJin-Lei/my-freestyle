import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import {
  type FitModel,
  type FitPrediction,
  type FitQuery,
  type FitReason,
  type FitSample,
  type HttpClient,
  type ModelRef,
  z,
} from "@freestyle/core";

export const DEFAULT_PYTHON_SIDECAR_URL = "http://127.0.0.1:8765";
export const DEFAULT_PYTHON_TIMEOUT_MS = 3_000;
export const DEFAULT_PYTHON_MODEL_ID = "python-fit-sidecar";

export const FeatureContributionSchema = z.object({
  feature: z.string().min(1),
  weight: z.number(),
  contribution: z.number(),
  detail: z.string().optional(),
});
export type FeatureContribution = z.infer<typeof FeatureContributionSchema>;

export const PythonScoreResponseSchema = z.object({
  score: z.number().min(0).max(1),
  recommendedSize: z.string().min(1).optional(),
  confidence: z.number().min(0).max(1),
  featureContributions: z.array(FeatureContributionSchema).default([]),
  modelVersion: z.string().min(1),
  notes: z.array(z.string()).default([]),
});
export type PythonScoreResponse = z.infer<typeof PythonScoreResponseSchema>;

export const PythonTrainResponseSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
});

export const PythonHealthResponseSchema = z.object({
  ok: z.boolean(),
  modelVersion: z.string().min(1),
  status: z.string().optional(),
  algorithm: z.string().optional(),
});

const StdioEnvelopeSchema = z.object({
  id: z.string().optional(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().optional(),
});

export interface PythonFitContext {
  readonly profile?: Record<string, unknown>;
  readonly history?: Record<string, unknown>;
}

export interface PythonScoreInput {
  readonly model?: ModelRef;
  readonly query: FitQuery;
  readonly context?: PythonFitContext;
}

export interface PythonScoreResult extends FitPrediction {
  readonly featureContributions: readonly FeatureContribution[];
  readonly notes: readonly string[];
}

export interface PythonHealthStatus {
  readonly ok: boolean;
  readonly mode: "http" | "stdio";
  readonly modelVersion?: string;
  readonly algorithm?: string;
  readonly latencyMs: number;
  readonly error?: string;
}

export type PythonFitErrorCode =
  | "non_loopback_blocked"
  | "transport_error"
  | "timeout"
  | "http_error"
  | "invalid_json"
  | "schema_validation_failed"
  | "process_error"
  | "circuit_open";

export class PythonFitModelError extends Error {
  readonly code: PythonFitErrorCode;
  readonly status?: number;
  readonly retryable: boolean;
  readonly detail?: string;

  constructor(init: {
    readonly code: PythonFitErrorCode;
    readonly status?: number;
    readonly retryable: boolean;
    readonly detail?: string;
  }) {
    const suffix = [init.status !== undefined ? String(init.status) : undefined, init.detail]
      .filter(Boolean)
      .join(":");
    super(suffix ? `python_fit_error:${init.code}:${suffix}` : `python_fit_error:${init.code}`);
    this.name = "PythonFitModelError";
    this.code = init.code;
    this.status = init.status;
    this.retryable = init.retryable;
    this.detail = init.detail;
  }
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: { stdio: ["pipe", "pipe", "pipe"] },
) => ChildProcessWithoutNullStreams;

export interface PythonFitModelOptions {
  readonly mode?: "http" | "stdio";
  readonly baseURL?: string;
  readonly allowRemoteHost?: boolean;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
  readonly http?: HttpClient;
  readonly pythonPath?: string;
  readonly scriptPath?: string;
  readonly spawn?: SpawnLike;
  readonly maxConsecutiveFailures?: number;
  readonly cooldownMs?: number;
  readonly fallback?: FitModel;
  readonly resolveContext?: (query: FitQuery) => Promise<PythonFitContext | undefined>;
}

export interface PythonFitModel extends FitModel {
  healthCheck(): Promise<PythonHealthStatus>;
  score(input: PythonScoreInput): Promise<PythonScoreResult>;
}

function isLoopbackHost(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "localhost.localdomain" || host === "::1") {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return true;
  }
  return false;
}

export function validateSidecarBaseUrl(rawBaseUrl: string, allowRemoteHost: boolean): URL {
  let url: URL;
  try {
    url = new URL(rawBaseUrl.trim());
  } catch {
    throw new PythonFitModelError({
      code: "non_loopback_blocked",
      retryable: false,
      detail: "invalid_sidecar_url",
    });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PythonFitModelError({
      code: "non_loopback_blocked",
      retryable: false,
      detail: `unsupported_protocol:${url.protocol}`,
    });
  }
  if (!allowRemoteHost && !isLoopbackHost(url.hostname)) {
    throw new PythonFitModelError({
      code: "non_loopback_blocked",
      retryable: false,
      detail: `host_not_loopback:${url.hostname}`,
    });
  }
  return url;
}

function parseJsonStrict<S extends z.ZodTypeAny>(raw: string, schema: S): z.infer<S> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PythonFitModelError({
      code: "invalid_json",
      retryable: false,
      detail: "malformed_json_payload",
    });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues
      .slice(0, 3)
      .map((item) => `${item.path.join(".") || "$"}:${item.message}`)
      .join("; ");
    throw new PythonFitModelError({
      code: "schema_validation_failed",
      retryable: false,
      detail: issue || "schema_mismatch",
    });
  }
  return result.data;
}

function toFitPrediction(modelId: string, parsed: PythonScoreResponse): PythonScoreResult {
  const reasons: FitReason[] = parsed.featureContributions.map((fc) => ({
    code: `python.feature.${fc.feature}`,
    message:
      fc.detail ??
      `${fc.feature}: ${fc.contribution >= 0 ? "+" : ""}${fc.contribution.toFixed(3)} (weight ${fc.weight})`,
    detail: fc,
  }));
  for (const note of parsed.notes) {
    reasons.push({ code: "python.note", message: note });
  }

  return {
    model: { id: modelId, version: parsed.modelVersion },
    result: {
      score: parsed.score,
      confidence: parsed.confidence,
      ...(parsed.recommendedSize
        ? {
            pick: {
              kind: "size",
              label: parsed.recommendedSize,
              value: parsed.recommendedSize,
            },
          }
        : {}),
      reasons,
    },
    featureContributions: parsed.featureContributions,
    notes: parsed.notes,
  };
}

export function createPythonFitModel(options: PythonFitModelOptions = {}): PythonFitModel {
  const mode = options.mode ?? "http";
  const timeoutMs = options.timeoutMs ?? DEFAULT_PYTHON_TIMEOUT_MS;
  const allowRemoteHost = options.allowRemoteHost ?? false;
  const maxFailures = options.maxConsecutiveFailures ?? 3;
  const cooldownMs = options.cooldownMs ?? 15_000;
  const baseEndpoint = (options.baseURL ?? DEFAULT_PYTHON_SIDECAR_URL).replace(/\/+$/, "");

  let consecutiveFailures = 0;
  let circuitOpenedAt = 0;

  function ensureCircuitReady(): void {
    if (maxFailures <= 0 || consecutiveFailures < maxFailures) {
      return;
    }
    if (Date.now() - circuitOpenedAt < cooldownMs) {
      throw new PythonFitModelError({
        code: "circuit_open",
        retryable: true,
        detail: `cooldown_${cooldownMs}ms`,
      });
    }
    consecutiveFailures = 0;
    circuitOpenedAt = 0;
  }

  function recordSuccess(): void {
    consecutiveFailures = 0;
    circuitOpenedAt = 0;
  }

  function recordFailure(): void {
    if (maxFailures <= 0) {
      return;
    }
    consecutiveFailures += 1;
    if (consecutiveFailures >= maxFailures) {
      circuitOpenedAt = Date.now();
    }
  }

  async function requestHttp(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<{ status: number; text: string }> {
    const base = validateSidecarBaseUrl(baseEndpoint, allowRemoteHost);
    const url = new URL(path, `${base.origin}${base.pathname.replace(/\/+$/, "")}/`).href;
    const headers: Record<string, string> =
      method === "POST"
        ? { "Content-Type": "application/json", Accept: "application/json" }
        : { Accept: "application/json" };
    const serialized = body !== undefined ? JSON.stringify(body) : undefined;

    if (options.http) {
      const http = options.http;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const res = await Promise.race([
          http.request({ method, url, headers, body: serialized }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(
                new PythonFitModelError({
                  code: "timeout",
                  retryable: true,
                  detail: `${timeoutMs}ms`,
                }),
              );
            }, timeoutMs);
          }),
        ]);
        return { status: res.status, text: res.body };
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
          method,
          headers,
          ...(serialized !== undefined ? { body: serialized } : {}),
          signal: controller.signal,
        });
        return { status: response.status, text: await response.text() };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new PythonFitModelError({
            code: "timeout",
            retryable: true,
            detail: `${timeoutMs}ms`,
          });
        }
        throw new PythonFitModelError({
          code: "transport_error",
          retryable: true,
          detail: error instanceof Error ? error.message.slice(0, 160) : String(error),
        });
      } finally {
        clearTimeout(timer);
      }
    }

    throw new PythonFitModelError({
      code: "transport_error",
      retryable: false,
      detail: "http_client_or_audited_fetch_required",
    });
  }

  async function requestStdio(
    action: "health" | "score" | "train",
    payload?: unknown,
  ): Promise<unknown> {
    const pythonPath = options.pythonPath ?? "python";
    const scriptPath = options.scriptPath;
    if (!scriptPath) {
      throw new PythonFitModelError({
        code: "process_error",
        retryable: false,
        detail: "python_script_path_missing",
      });
    }

    const spawnFn: SpawnLike = options.spawn ?? (spawn as unknown as SpawnLike);
    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";
      const child = spawnFn(pythonPath, [scriptPath, "--stdio"], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      const finish = (err: Error | null, value?: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (!child.killed) {
          try {
            child.kill("SIGKILL");
          } catch {
            // 忽略进程已退出时的清理异常
          }
        }
        if (err) {
          reject(err);
        } else {
          resolve(value);
        }
      };

      const timer = setTimeout(() => {
        finish(
          new PythonFitModelError({
            code: "timeout",
            retryable: true,
            detail: `${timeoutMs}ms`,
          }),
        );
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer | string) => {
        stdoutBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
        const newlineIndex = stdoutBuf.indexOf("\n");
        if (newlineIndex >= 0) {
          const line = stdoutBuf.slice(0, newlineIndex).trim();
          try {
            const envelope = parseJsonStrict(line, StdioEnvelopeSchema);
            if (!envelope.ok) {
              finish(
                new PythonFitModelError({
                  code: "process_error",
                  retryable: true,
                  detail: envelope.error ?? "python_worker_error",
                }),
              );
              return;
            }
            finish(null, envelope.result);
          } catch (parseErr) {
            finish(parseErr instanceof Error ? parseErr : new Error(String(parseErr)));
          }
        }
      });

      child.stderr.on("data", (chunk: Buffer | string) => {
        stderrBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      });

      child.on("error", (err: Error) => {
        finish(
          new PythonFitModelError({
            code: "process_error",
            retryable: true,
            detail: err.message.slice(0, 160),
          }),
        );
      });

      child.on("exit", (code: number | null) => {
        if (!settled) {
          finish(
            new PythonFitModelError({
              code: "process_error",
              retryable: true,
              detail: stderrBuf.trim().slice(0, 160) || `exit_code_${code ?? "unknown"}`,
            }),
          );
        }
      });

      const linePayload = `${JSON.stringify({ id: "req-1", action, payload: payload ?? {} })}\n`;
      child.stdin.write(linePayload);
      child.stdin.end();
    });
  }

  async function callSidecar<S extends z.ZodTypeAny>(
    action: "health" | "score" | "train",
    httpMethod: "GET" | "POST",
    httpPath: string,
    payload: unknown,
    schema: S,
    bypassCircuit = false,
  ): Promise<z.infer<S>> {
    if (!bypassCircuit) {
      ensureCircuitReady();
    }
    try {
      if (mode === "stdio") {
        const result = await requestStdio(action, payload);
        const checked = schema.safeParse(result);
        if (!checked.success) {
          throw new PythonFitModelError({
            code: "schema_validation_failed",
            retryable: false,
            detail: checked.error.issues[0]?.message ?? "stdio_schema_mismatch",
          });
        }
        if (!bypassCircuit) {
          recordSuccess();
        }
        return checked.data;
      }

      const { status, text } = await requestHttp(httpMethod, httpPath, payload);
      if (status < 200 || status >= 300) {
        throw new PythonFitModelError({
          code: "http_error",
          status,
          retryable: status === 429 || status >= 500,
          detail: text.trim().slice(0, 160) || "http_failure",
        });
      }
      const parsed = parseJsonStrict(text, schema);
      if (!bypassCircuit) {
        recordSuccess();
      }
      return parsed;
    } catch (error) {
      if (!bypassCircuit) {
        recordFailure();
      }
      throw error;
    }
  }

  async function score(input: PythonScoreInput): Promise<PythonScoreResult> {
    const modelId = input.model?.id ?? DEFAULT_PYTHON_MODEL_ID;
    const context =
      input.context ??
      (options.resolveContext ? await options.resolveContext(input.query) : undefined);
    const payload = {
      model: input.model ?? { id: modelId, version: "latest" },
      category: input.query.category,
      offer: input.query.offer,
      ...(context?.profile ? { profile: context.profile } : {}),
      ...(context?.history ? { history: context.history } : {}),
    };

    try {
      const parsed = await callSidecar(
        "score",
        "POST",
        "fit/score",
        payload,
        PythonScoreResponseSchema,
      );
      return toFitPrediction(modelId, parsed);
    } catch (error) {
      if (options.fallback) {
        const fallbackPrediction = await options.fallback.predict(
          input.model ?? { id: modelId, version: "fallback" },
          input.query,
        );
        return {
          ...fallbackPrediction,
          featureContributions: [],
          notes: [
            `python_sidecar_fallback:${error instanceof Error ? error.message : String(error)}`,
          ],
        };
      }
      throw error;
    }
  }

  async function train(samples: readonly FitSample[]): Promise<ModelRef> {
    try {
      return await callSidecar(
        "train",
        "POST",
        "fit/train",
        { samples },
        PythonTrainResponseSchema,
      );
    } catch (error) {
      if (options.fallback) {
        return options.fallback.train(samples);
      }
      throw error;
    }
  }

  async function predict(model: ModelRef, query: FitQuery): Promise<FitPrediction> {
    const scored = await score({ model, query });
    return {
      model: scored.model,
      result: scored.result,
    };
  }

  async function healthCheck(): Promise<PythonHealthStatus> {
    const started = Date.now();
    try {
      const res = await callSidecar(
        "health",
        "GET",
        "health",
        undefined,
        PythonHealthResponseSchema,
        true,
      );
      return {
        ok: res.ok,
        mode,
        modelVersion: res.modelVersion,
        algorithm: res.algorithm,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        mode,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    train,
    predict,
    score,
    healthCheck,
  };
}
