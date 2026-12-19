import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildImageGenerator } from "../apps/server/src/image-factory";
import { createHttpApp } from "../packages/interface-http/src/index";
import preview from "../packages/module-preview/src/index";
import {
  CapabilityRegistryImpl,
  createAssetStore,
  createConfirmationIssuer,
  createJobStore,
  createSqliteRepository,
  openDatabase,
  platformMigrations,
  runMigrations,
} from "../packages/platform/src/index";

it("chains a first-stage preview and a confirmed pose edit through the existing HTTP and OpenRouter paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "freestyle-pose-http-"));
  const db = openDatabase(":memory:");
  try {
    runMigrations(
      db,
      [
        { id: "platform", migrations: platformMigrations },
        { id: "preview", migrations: preview.migrations ?? [] },
      ],
      { info: () => undefined, warn: () => undefined, error: () => undefined },
    );
    const assets = createAssetStore(db, dir);
    const original = await assets.put(Buffer.from("original-photo"), "image/jpeg");
    const requests: Record<string, unknown>[] = [];
    const generator = buildImageGenerator(
      {
        id: "openrouter",
        kind: "image",
        label: "OpenRouter",
        baseURL: "https://openrouter.ai/api/v1",
        model: "openai/gpt-image-2.6-sunburst",
        flavor: "openrouter",
        apiKey: "mock-token",
        mode: "edits",
        referenceField: "image",
        aspectRatio: "9:16",
        extra: {},
        sharedText: false,
        source: "settings",
      },
      {
        assets,
        jobStore: createJobStore(db),
        createAuditedFetch: () => async (_input, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return Response.json({
            data: [{ b64_json: Buffer.from(`image-${requests.length}`).toString("base64") }],
          });
        },
      },
    );
    const registry = new CapabilityRegistryImpl();
    const ports = new Map<string, unknown>([
      ["AssetStore", assets],
      ["ImageGenerator", generator],
    ]);
    preview.register({
      repository: createSqliteRepository(db, "preview_"),
      packs: { get: () => undefined, list: () => [] },
      ports: { get: <T>(name: string) => ports.get(name) as T | undefined },
      capability: (capability) => registry.register(capability),
      on: () => undefined,
      scorer: () => undefined,
      filter: () => undefined,
    });
    const origin = "http://127.0.0.1:3456";
    const app = createHttpApp({
      registry,
      modules: [],
      packs: [],
      assets,
      confirmations: createConfirmationIssuer(),
      ctx: {
        call: async () => ({}),
        emit: () => undefined,
        now: () => new Date("2026-12-16T00:00:00Z"),
      },
    });
    const post = (path: string, body: unknown) =>
      app.request(`${origin}${path}`, {
        method: "POST",
        headers: {
          Host: "127.0.0.1:3456",
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    async function tokenFor(capabilityId: string): Promise<string> {
      const response = await post("/api/confirmations", { capabilityId });
      expect(response.status).toBe(201);
      return (await response.json()).token;
    }

    const first = await post("/api/capabilities/preview.generate", {
      scene: "apparel",
      subjectAssetId: original.id,
      confirmToken: await tokenFor("preview.generate"),
    });
    expect(first.status).toBe(200);
    const anchor = await first.json();
    expect(anchor).toMatchObject({ status: "succeeded" });
    expect(requests[0]).toHaveProperty("provider.options.openai.complexity", "low");
    const pose = {
      anchorResultAssetId: anchor.assetId,
      originalSubjectAssetId: original.id,
      posePreset: "back_three_quarter",
      sourceDimensions: { width: 900, height: 1200 },
      quality: "medium",
    };
    const estimate = await post("/api/capabilities/preview.estimatePose", pose);
    expect(estimate.status).toBe(200);
    const quote = await estimate.json();
    expect(quote).toMatchObject({
      configured: true,
      cacheHit: false,
      resolution: { width: 1152, height: 1536 },
    });
    const path = "/api/capabilities/preview.derivePose";
    expect((await post(path, pose)).status).toBe(403);
    expect(
      (await post(path, { ...pose, confirmToken: await tokenFor("preview.generate") })).status,
    ).toBe(403);
    expect(requests).toHaveLength(1);
    const correctToken = await tokenFor("preview.derivePose");
    const resultResponse = await post(path, { ...pose, confirmToken: correctToken });
    expect(resultResponse.status).toBe(200);
    const result = await resultResponse.json();
    expect(result).toMatchObject({
      status: "succeeded",
      cached: false,
      resolution: quote.resolution,
      estimatedCostUsd: quote.estimatedCostUsd,
      cacheKey: quote.cacheKey,
    });
    expect((await post(path, { ...pose, confirmToken: correctToken })).status).toBe(403);
    expect(
      await (
        await post(path, { ...pose, confirmToken: await tokenFor("preview.derivePose") })
      ).json(),
    ).toMatchObject({
      status: "succeeded",
      cached: true,
      assetId: result.assetId,
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toHaveProperty("provider.options.openai.complexity");
    expect(requests[1]).toMatchObject({
      aspect_ratio: "3:4",
      quality: "medium",
      input_references: [
        {
          type: "image_url",
          image_url: { url: `data:image/png;base64,${Buffer.from("image-1").toString("base64")}` },
        },
        {
          type: "image_url",
          image_url: {
            url: `data:image/jpeg;base64,${Buffer.from("original-photo").toString("base64")}`,
          },
        },
      ],
    });
    const override = await post("/api/capabilities/preview.generate", {
      scene: "apparel",
      subjectAssetId: original.id,
      complexity: "high",
      confirmToken: await tokenFor("preview.generate"),
    });
    expect(await override.json()).toMatchObject({ status: "succeeded", cached: false });
    expect(requests[2]).toHaveProperty("provider.options.openai.complexity", "high");
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
