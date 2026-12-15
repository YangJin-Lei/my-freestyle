import type { SqliteDatabase } from "./db";
import { withDbLock } from "./db-lock";

export interface AuditEntry {
  readonly adapter: string;
  readonly action: string;
  readonly dataClasses?: readonly string[];
  readonly detail?: unknown;
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}

export function createAuditLog(db: SqliteDatabase): AuditLog {
  return {
    async record(entry) {
      const detail = entry.detail === undefined ? null : JSON.stringify(entry.detail);
      await withDbLock(db, () =>
        db
          .prepare(
            "INSERT INTO audit_log (at, adapter, action, data_classes, detail) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            new Date().toISOString(),
            entry.adapter,
            entry.action,
            JSON.stringify(entry.dataClasses ?? []),
            detail,
          ),
      );
    },
  };
}

export interface AuditingFetchOptions {
  readonly adapter: string;
  readonly dataClasses?: readonly string[];
  readonly baseFetch?: typeof fetch;
  readonly log?: (message: string, detail?: unknown) => void;
}

function safeUrl(input: string | URL | Request, originOnly = false): string {
  try {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    return originOnly ? url.origin : `${url.origin}${url.pathname}`;
  } catch {
    return "unknown";
  }
}

/**
 * 包装 fetch：每次出网请求写入 audit_log（只记录 host+path，不记录 query、
 * header 与 body，避免泄露签名参数或用户数据），同时保留原有日志行为。
 */
export function createAuditingFetch(
  db: SqliteDatabase,
  options: AuditingFetchOptions,
): typeof fetch {
  const audit = createAuditLog(db);
  const baseFetch = options.baseFetch ?? fetch;

  return async (input, init) => {
    const origin = safeUrl(input, true);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const started = Date.now();
    options.log?.("egress_request", { adapter: options.adapter, method, url: origin });
    try {
      const response = await baseFetch(input, init);
      await audit
        .record({
          adapter: options.adapter,
          action: "http_request",
          dataClasses: options.dataClasses ?? [],
          detail: {
            method,
            url: response.ok ? safeUrl(input) : origin,
            status: response.status,
            ms: Date.now() - started,
            ...(!response.ok
              ? {
                  code: "http_error",
                  retryable:
                    response.status === 408 || response.status === 429 || response.status >= 500,
                }
              : {}),
          },
        })
        .catch(() => undefined);
      return response;
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      await audit
        .record({
          adapter: options.adapter,
          action: "http_request",
          dataClasses: options.dataClasses ?? [],
          detail: {
            method,
            url: origin,
            status: 0,
            ms: Date.now() - started,
            code: aborted ? "aborted" : timedOut ? "timeout" : "transport_error",
            retryable: !aborted,
          },
        })
        .catch(() => undefined);
      throw error;
    }
  };
}
