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

const transportCategories: ReadonlyMap<string, string> = new Map([
  ["ECONNRESET", "connection_reset"],
  ["EPIPE", "connection_reset"],
  ["UND_ERR_SOCKET", "socket_closed"],
  ["ECONNREFUSED", "connection_refused"],
  ["EAI_AGAIN", "dns_temporary_failure"],
  ["ENOTFOUND", "dns_not_found"],
  ["ETIMEDOUT", "network_timeout"],
  ["UND_ERR_CONNECT_TIMEOUT", "connect_timeout"],
  ["UND_ERR_HEADERS_TIMEOUT", "headers_timeout"],
  ["UND_ERR_BODY_TIMEOUT", "body_timeout"],
  ["ENETUNREACH", "network_unreachable"],
  ["EHOSTUNREACH", "network_unreachable"],
  ["CERT_HAS_EXPIRED", "tls_certificate_error"],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", "tls_certificate_error"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls_certificate_error"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "tls_certificate_error"],
  ["PROXY_CONNECT_FAILED", "proxy_connect_failed"],
]);

function transportCause(error: unknown): { transportCode?: string; transportCategory: string } {
  const pending = [error];
  const seen = new Set<Error>();
  for (let index = 0; index < pending.length && index < 12; index++) {
    const current = pending[index];
    if (!(current instanceof Error) || seen.has(current)) continue;
    seen.add(current);
    const code = (current as NodeJS.ErrnoException).code;
    const category = typeof code === "string" ? transportCategories.get(code) : undefined;
    if (category) return { transportCode: code, transportCategory: category };
    pending.push(current.cause);
    if (current instanceof AggregateError) pending.push(...current.errors.slice(0, 8));
  }
  return { transportCategory: "unclassified_transport_error" };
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
      const failure = {
        adapter: options.adapter,
        method,
        url: origin,
        status: 0,
        ms: Date.now() - started,
        code: aborted ? "aborted" : timedOut ? "timeout" : "transport_error",
        ...(aborted || timedOut
          ? { transportCategory: aborted ? "request_aborted" : "request_timeout" }
          : transportCause(error)),
        retryable: !aborted,
        retryAdvice: aborted
          ? "Do not retry a cancelled request."
          : "Check provider status, billing and the local network or proxy before an authorized retry. Do not automatically retry paid requests.",
      };
      await audit
        .record({
          adapter: options.adapter,
          action: "http_request",
          dataClasses: options.dataClasses ?? [],
          detail: failure,
        })
        .catch(() => undefined);
      options.log?.("egress_failure", failure);
      throw error;
    }
  };
}
