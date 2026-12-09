import { randomUUID } from "node:crypto";
import type { JobQuery, JobRecord, JobStatus, JobStore, JobUpdate } from "@freestyle/core";
import type { SqliteDatabase } from "./db";
import { withDbLock } from "./db-lock";

interface JobRow {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly payload: string | null;
  readonly result: string | null;
  readonly attempts: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const JOB_STATUSES: ReadonlySet<string> = new Set(["pending", "running", "succeeded", "failed"]);

function parseJson(text: string | null): unknown {
  if (text === null) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toRecord(row: JobRow): JobRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: (JOB_STATUSES.has(row.status) ? row.status : "failed") as JobStatus,
    payload: parseJson(row.payload),
    result: parseJson(row.result),
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createJobStore(db: SqliteDatabase): JobStore {
  const now = () => new Date().toISOString();

  return {
    async create(kind, payload) {
      const id = randomUUID();
      const timestamp = now();
      const payloadJson = payload === undefined ? null : JSON.stringify(payload);
      await withDbLock(db, () =>
        db
          .prepare(
            `INSERT INTO jobs (id, kind, status, payload, result, attempts, created_at, updated_at)
             VALUES (?, ?, 'pending', ?, NULL, 0, ?, ?)`,
          )
          .run(id, kind, payloadJson, timestamp, timestamp),
      );
      return {
        id,
        kind,
        status: "pending",
        payload,
        attempts: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
    },

    async update(id, patch: JobUpdate) {
      const sets: string[] = ["updated_at = ?"];
      const params: unknown[] = [now()];
      if (patch.status !== undefined) {
        sets.push("status = ?");
        params.push(patch.status);
      }
      if (patch.result !== undefined) {
        sets.push("result = ?");
        params.push(JSON.stringify(patch.result));
      }
      if (patch.attempts !== undefined) {
        sets.push("attempts = ?");
        params.push(patch.attempts);
      }
      params.push(id);
      await withDbLock(db, () =>
        db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`).run(...params),
      );
    },

    async get(id) {
      const row = await withDbLock(
        db,
        () =>
          db
            .prepare(
              "SELECT id, kind, status, payload, result, attempts, created_at, updated_at FROM jobs WHERE id = ?",
            )
            .get(id) as JobRow | undefined,
      );
      return row ? toRecord(row) : undefined;
    },

    async list(query: JobQuery = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (query.kind !== undefined) {
        clauses.push("kind = ?");
        params.push(query.kind);
      }
      if (query.status !== undefined) {
        clauses.push("status = ?");
        params.push(query.status);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
      const rows = await withDbLock(
        db,
        () =>
          db
            .prepare(
              `SELECT id, kind, status, payload, result, attempts, created_at, updated_at
               FROM jobs ${where} ORDER BY created_at DESC LIMIT ?`,
            )
            .all(...params, limit) as JobRow[],
      );
      return rows.map(toRecord);
    },

    async failInterrupted() {
      const timestamp = now();
      const interrupted = { status: "failed", error: "interrupted_by_restart" };
      return withDbLock(
        db,
        () =>
          db
            .prepare(
              `UPDATE jobs SET status = 'failed', result = ?, updated_at = ?
             WHERE status IN ('pending', 'running')`,
            )
            .run(JSON.stringify(interrupted), timestamp).changes,
      );
    },
  };
}
