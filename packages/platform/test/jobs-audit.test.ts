import type { Logger } from "@freestyle/core";
import { describe, expect, it } from "vitest";
import {
  createAuditingFetch,
  createAuditLog,
  createJobStore,
  openDatabase,
  platformMigrations,
  runMigrations,
  type SqliteDatabase,
} from "../src/index";

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function createDb(): SqliteDatabase {
  const db = openDatabase(":memory:");
  runMigrations(db, [{ id: "platform", migrations: platformMigrations }], silentLogger);
  return db;
}

describe("createJobStore", () => {
  it("创建、更新并查询任务", async () => {
    const db = createDb();
    const store = createJobStore(db);

    const job = await store.create("image_generate", { model: "test-model" });
    expect(job.status).toBe("pending");

    await store.update(job.id, { status: "running" });
    expect((await store.get(job.id))?.status).toBe("running");

    const result = { status: "succeeded", images: [] };
    await store.update(job.id, { status: "succeeded", result });
    const finished = await store.get(job.id);
    expect(finished?.status).toBe("succeeded");
    expect(finished?.result).toEqual(result);
    expect(finished?.payload).toEqual({ model: "test-model" });
    db.close();
  });

  it("按 kind 过滤列表", async () => {
    const db = createDb();
    const store = createJobStore(db);

    await store.create("image_generate");
    await store.create("preview.generate");
    await store.create("image_generate");

    const imageJobs = await store.list({ kind: "image_generate" });
    expect(imageJobs).toHaveLength(2);
    expect(imageJobs.every((job) => job.kind === "image_generate")).toBe(true);
    db.close();
  });

  it("重启后将未完成任务标记为失败", async () => {
    const db = createDb();
    const store = createJobStore(db);

    const running = await store.create("image_generate");
    await store.update(running.id, { status: "running" });
    const pending = await store.create("image_generate");
    const done = await store.create("image_generate");
    await store.update(done.id, { status: "succeeded", result: { status: "succeeded" } });

    expect(await store.failInterrupted()).toBe(2);
    expect((await store.get(running.id))?.status).toBe("failed");
    expect((await store.get(pending.id))?.status).toBe("failed");
    expect((await store.get(done.id))?.status).toBe("succeeded");
    db.close();
  });
});

describe("createAuditLog / createAuditingFetch", () => {
  it("出网请求写入 audit_log，不含 query 参数", async () => {
    const db = createDb();
    const requests: string[] = [];
    const audited = createAuditingFetch(db, {
      adapter: "test-provider",
      dataClasses: ["photos"],
      baseFetch: async (input) => {
        requests.push(String(input));
        return new Response("{}", { status: 200 });
      },
    });

    const response = await audited("https://api.example.com/v1/images?key=secret", {
      method: "POST",
    });
    expect(response.status).toBe(200);

    const rows = db
      .prepare("SELECT adapter, action, data_classes, detail FROM audit_log")
      .all() as { adapter: string; action: string; data_classes: string; detail: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.adapter).toBe("test-provider");
    expect(rows[0]?.action).toBe("http_request");
    expect(rows[0]?.data_classes).toBe(JSON.stringify(["photos"]));
    const detail = JSON.parse(rows[0]?.detail ?? "{}") as Record<string, unknown>;
    expect(detail.url).toBe("https://api.example.com/v1/images");
    expect(JSON.stringify(detail)).not.toContain("secret");
    db.close();
  });

  it("请求失败也记录审计", async () => {
    const db = createDb();
    const log: unknown[] = [];
    const audited = createAuditingFetch(db, {
      adapter: "test-provider",
      log: (_message, detail) => log.push(detail),
      baseFetch: async () => {
        throw new Error(
          "network_down https://example.invalid/p?signature=SIGNED_TOKEN PHOTO_BYTES PRIVATE_PROFILE",
          {
            cause: new AggregateError([
              Object.assign(new Error("PRIVATE_PATH"), { code: "ECONNRESET" }),
            ]),
          },
        );
      },
    });

    await expect(
      audited("https://api.example.com/PRIVATE_PATH?signature=SIGNED_TOKEN"),
    ).rejects.toThrow("network_down");

    const rows = db.prepare("SELECT detail FROM audit_log").all() as { detail: string }[];
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]?.detail ?? "{}")).toMatchObject({
      status: 0,
      code: "transport_error",
      transportCode: "ECONNRESET",
      transportCategory: "connection_reset",
      retryAdvice: expect.stringContaining("Do not automatically retry paid requests"),
      retryable: true,
      url: "https://api.example.com",
    });
    expect(JSON.stringify([rows, log])).not.toMatch(
      /SIGNED_TOKEN|PHOTO_BYTES|PRIVATE_PROFILE|PRIVATE_PATH|network_down/,
    );
    db.close();
  });

  it("createAuditLog 直接记录", async () => {
    const db = createDb();
    const audit = createAuditLog(db);
    await audit.record({ adapter: "manual", action: "export", detail: { rows: 3 } });

    const rows = db.prepare("SELECT adapter, action FROM audit_log").all();
    expect(rows).toEqual([{ adapter: "manual", action: "export" }]);
    db.close();
  });
});
