import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import {
  CapabilityRegistryImpl,
  createAssetStore,
  createJobStore,
  createSqliteRepository,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "../../platform/src/index";
import { createPreviewModule, type PreviewModuleOptions } from "../src/index";

export async function previewFixture(
  options?: PreviewModuleOptions,
  dependencies: Record<string, unknown> = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "freestyle-preview-"));
  const db = openDatabase(":memory:");
  onTestFinished(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const module = createPreviewModule(options);
  runMigrations(
    db,
    [
      { id: "platform", migrations: platformMigrations },
      { id: "preview", migrations: module.migrations ?? [] },
    ],
    { info: () => undefined, warn: () => undefined, error: () => undefined },
  );
  const assets = createAssetStore(db, dir);
  const jobs = createJobStore(db);
  const registry = new CapabilityRegistryImpl();
  const ports: Record<string, unknown> = { AssetStore: assets, JobStore: jobs, ...dependencies };
  module.register({
    repository: createSqliteRepository(db, "preview_"),
    packs: { get: () => undefined, list: () => [] },
    ports: { get: <T>(name: string) => ports[name] as T | undefined },
    capability: (capability) => registry.register(capability),
    on: () => undefined,
    scorer: () => undefined,
    filter: () => undefined,
  });
  const ctx = {
    call: async () => ({}),
    emit: () => undefined,
    now: () => new Date("2026-12-16T00:00:00Z"),
  };
  return {
    dir,
    db,
    assets,
    jobs,
    registry,
    ctx,
    call: (id: string, input: unknown) => registry.call(id, input, ctx),
  };
}
