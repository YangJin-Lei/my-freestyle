import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  type AnyCapability,
  type AssetInfo,
  type Ctx,
  ImageCap,
  type ImageGenerator,
  type ImageRequest,
  type PosePresetId,
  PosePreviewInput,
  type Repository,
  type StoredAsset,
} from "@freestyle/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPreviewCacheKey, computeBytesSha256 } from "../src/cache";
import preview from "../src/index";
import { PoseEstimate, PoseResult } from "../src/pose";
import { buildPosePrompt } from "../src/pose-prompts";

const BASE = { anchorResultAssetId: "anchor", posePreset: "three_quarter_turn" } as const;
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function setup(overrides: Partial<ImageGenerator> = {}) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  for (const migration of preview.migrations ?? []) {
    for (const sql of migration.up) db.exec(sql);
  }
  const stored = new Map<string, StoredAsset>();
  function seed(id: string, bytes: Uint8Array): AssetInfo {
    const info = {
      id,
      mime: "image/png",
      bytes: bytes.byteLength,
      sha256: "",
      createdAt: "2026-12-16T00:00:00Z",
      url: `/api/assets/${id}`,
    };
    stored.set(id, { info, bytes });
    return info;
  }
  seed("anchor", Buffer.from("anchor-bytes"));
  seed("source", Buffer.from("original-face"));
  seed("same-bytes", Buffer.from("anchor-bytes"));
  const assets = {
    get: async (id: string) => stored.get(id),
    put: async (bytes: Uint8Array) => seed(`result-${stored.size}`, bytes),
  };
  const requests: ImageRequest[] = [];
  let complexity = "low";
  const generator: ImageGenerator = {
    id: "openrouter",
    model: "openai/gpt-image-2.6-sunburst",
    capabilities: new Set([ImageCap.ReferenceImages, ImageCap.MultiReference]),
    dataLeavesDevice: true,
    dataClasses: new Set(["photos"]),
    maxReferences: 16,
    resolveOptions: (params) => ({
      size: params?.width && params.height ? `${params.width}x${params.height}` : undefined,
      quality: typeof params?.extra?.quality === "string" ? params.extra.quality : undefined,
      complexity,
    }),
    generate: async (request) => {
      requests.push(request);
      return [
        { mime: "image/png", base64: Buffer.from(`result-${requests.length}`).toString("base64") },
      ];
    },
    submit: async () => ({ id: "unused", adapterId: "test" }),
    poll: async () => ({ status: "pending" }),
    ...overrides,
  };
  const repository: Repository = {
    async all<T>(sql: string, params: readonly unknown[] = []) {
      return db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
    },
    async get<T>(sql: string, params: readonly unknown[] = []) {
      return db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
    },
    async run(sql, params = []) {
      db.prepare(sql).run(...(params as SQLInputValue[]));
    },
    async transaction(work) {
      return work(repository);
    },
  };
  const capabilities = new Map<string, AnyCapability>();
  const ports = new Map<string, unknown>([
    ["AssetStore", assets],
    ["ImageGenerator", generator],
  ]);
  preview.register({
    repository,
    packs: { get: () => undefined, list: () => [] },
    ports: { get: <T>(name: string) => ports.get(name) as T | undefined },
    capability: (cap) => capabilities.set(cap.id, cap),
    on: () => undefined,
    scorer: () => undefined,
    filter: () => undefined,
  });
  const ctx: Ctx = {
    call: async () => {
      throw new Error("Pose should not read the profile or history");
    },
    emit: () => undefined,
    now: () => new Date("2026-12-16T00:00:00Z"),
  };
  async function call(id: "preview.estimatePose" | "preview.derivePose", input: unknown = BASE) {
    const cap = capabilities.get(id);
    if (!cap) throw new Error(`Missing capability ${id}`);
    const parsed = cap.input.parse(input);
    return cap.output.parse(await cap.handler(parsed, ctx));
  }
  async function estimatePose(input?: unknown) {
    return PoseEstimate.parse(await call("preview.estimatePose", input));
  }
  async function generatePose(input?: unknown) {
    return PoseResult.options[0].parse(await call("preview.derivePose", input));
  }
  return {
    db,
    call,
    estimatePose,
    generatePose,
    requests,
    capabilities,
    setComplexity: (value: string) => {
      complexity = value;
    },
  };
}

describe("pose prompts", () => {
  it.each([
    ["three_quarter_turn", "Turn torso and hips 35 degrees"],
    ["hands_in_pockets", "put both hands in existing pockets"],
    ["walking_stride", "weight moving onto the lead foot"],
    ["slight_lean", "Compress fabric at that waist"],
    ["back_three_quarter", "Turn about 135 degrees"],
  ] as const)(
    "keeps the fitted outfit and landmark direction in %s",
    (posePreset: PosePresetId, direction: string) => {
      for (const hasOriginal of [false, true]) {
        const input = PosePreviewInput.parse({ ...BASE, posePreset });
        const prompt = buildPosePrompt(input, hasOriginal);
        expect(prompt).toContain(direction);
        expect(prompt).toContain("Image 1 anchors the fitted outfit and body shape");
        expect(prompt).toContain("physical top and bottom lengths, shoulder ease");
        expect(prompt).toContain("Never invent or sharpen them into real brand names");
        expect(prompt).toContain("Keep the whole body in frame");
        expect(prompt).toContain("Keep Image 1's background and light direction");
        expect(prompt.split(/\s+/u).length).toBeGreaterThanOrEqual(90);
        expect(prompt.split(/\s+/u).length).toBeLessThanOrEqual(
          posePreset === "hands_in_pockets" ? 170 : 150,
        );
        if (hasOriginal) {
          expect(prompt).toContain("Image 2 is identity only");
          expect(prompt).toContain("Never copy its old clothes");
        } else {
          expect(prompt).not.toContain("Image 2");
        }
      }
    },
  );

  it("keeps mid framing, swaps the background, and fits both hints into the prompt budget", () => {
    const input = PosePreviewInput.parse({
      ...BASE,
      framing: "mid",
      preserveBackground: false,
      posePreset: "back_three_quarter",
      garmentSummary: "soft cotton ".repeat(17),
      customPoseNote: "stand gently ".repeat(11),
    });
    const prompt = buildPosePrompt(input, true);
    expect(prompt).toContain("Do not invent legs or feet");
    expect(prompt).toContain("neutral-gray studio with soft overcast daylight and no yellow cast");
    expect(prompt).toContain("Garment: soft cotton");
    expect(prompt).toContain("Pose note: stand gently");
    expect(prompt).not.toContain("Keep Image 1's background");
    expect(prompt.split(/\s+/u).length).toBeLessThanOrEqual(150);
  });
});

it("regenerates hands-in-pockets after the front hem lock changes the v2 prompt fingerprint", async () => {
  const { db, generatePose, estimatePose, requests } = setup();
  const input = { ...BASE, posePreset: "hands_in_pockets" };
  const result = await generatePose(input);
  const { spec_json } = db
    .prepare("SELECT spec_json FROM preview_cache WHERE cache_key = ?")
    .get(result.cacheKey ?? "") as { spec_json: string };
  const { version, ...spec } = JSON.parse(spec_json);
  expect(version).toBe(2);
  const lock =
    " Maintain the exact lower-hip front hem height from Image 1; only lift or crease the side hem locally around the pocket entry where the wrists enter—strictly FORBIDDEN to hike up the entire front hem or shorten the torso.";
  const prompt = result.prompt ?? "";
  expect(prompt).toContain(lock);
  const old = buildPreviewCacheKey({
    ...spec,
    promptSha256: computeBytesSha256(Buffer.from(prompt.replace(lock, ""))),
  });
  expect(old.cacheKey).not.toBe(result.cacheKey);
  db.prepare("UPDATE preview_cache SET cache_key = ?, spec_json = ? WHERE cache_key = ?").run(
    old.cacheKey,
    old.specJson,
    result.cacheKey ?? "",
  );
  expect(await estimatePose(input)).toMatchObject({ cacheHit: false });
  expect(await generatePose(input)).toMatchObject({ cacheKey: result.cacheKey, cached: false });
  expect(requests).toHaveLength(2);
});

describe("preview pose capabilities", () => {
  it("accepts the shared schema, deduplicates identical bytes and enforces model limits", async () => {
    const { capabilities, call, requests } = setup({ maxReferences: 1 });
    expect(capabilities.get("preview.estimatePose")?.risk).toBe("read");
    expect(capabilities.get("preview.derivePose")?.risk).toBe("side_effect");
    expect(PosePreviewInput.parse(BASE)).toMatchObject({
      framing: "full",
      preserveBackground: true,
    });
    expect(() => PosePreviewInput.parse({ ...BASE, customPoseNote: "x".repeat(161) })).toThrow();
    expect(() => PosePreviewInput.parse({ ...BASE, garmentSummary: "x".repeat(241) })).toThrow();
    expect(() =>
      PosePreviewInput.parse({ ...BASE, sourceDimensions: { width: 0, height: 900 } }),
    ).toThrow();
    const exceeded = { ...BASE, originalSubjectAssetId: "source" };
    const limit = { code: "reference_limit_exceeded", maxReferences: 1, actualReferences: 2 };
    expect(await call("preview.estimatePose", exceeded)).toMatchObject({ error: limit });
    expect(await call("preview.derivePose", exceeded)).toMatchObject({
      status: "failed",
      error: limit,
    });
    expect(requests).toHaveLength(0);
    for (const originalSubjectAssetId of ["anchor", "same-bytes"]) {
      expect(await call("preview.derivePose", { ...BASE, originalSubjectAssetId })).toMatchObject({
        status: "succeeded",
      });
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]?.references?.map((ref) => ref.id)).toEqual(["anchor"]);
    expect(requests[0]?.prompt).not.toContain("Image 2");
  });

  it("quotes the executed source aspect, quality and ordered references, then reuses a free cache hit", async () => {
    const { call, estimatePose, generatePose, requests } = setup();
    const input = {
      ...BASE,
      sourceDimensions: { width: 900, height: 1200 },
      originalSubjectAssetId: "source",
      quality: "medium",
    };
    const estimate = await estimatePose(input);
    expect(requests).toHaveLength(0);
    const result = await generatePose(input);
    expect(estimate).toMatchObject({ cacheHit: false, resolution: { width: 900, height: 1200 } });
    expect(result).toMatchObject({
      cached: false,
      cacheKey: estimate.cacheKey,
      resolution: estimate.resolution,
      estimatedCostUsd: estimate.estimatedCostUsd,
      costBreakdown: estimate.costBreakdown,
    });
    expect(result.costBreakdown.referenceImageCount).toBe(2);
    expect(requests[0]?.execution).toMatchObject({ size: "900x1200", quality: "medium" });
    expect(requests[0]?.references?.map((ref) => ref.id)).toEqual(["anchor", "source"]);
    expect(requests[0]?.prompt).toContain("Image 2 is identity only");
    expect(await call("preview.estimatePose", input)).toMatchObject({
      cacheHit: true,
      cachedAssetId: result.assetId,
      estimatedCostUsd: { min: 0, max: 0 },
    });
    expect(await call("preview.derivePose", input)).toMatchObject({
      cached: true,
      assetId: result.assetId,
    });
    expect(requests).toHaveLength(1);
    expect(await call("preview.derivePose", { ...input, forceRefresh: true })).toMatchObject({
      cached: false,
      cacheKey: estimate.cacheKey,
    });
    expect(requests).toHaveLength(2);
  });

  it("separates all pose edits and effective provider options in the v2 fingerprint", async () => {
    const { db, generatePose, requests, setComplexity } = setup();
    const base = await generatePose();
    for (const change of [
      { posePreset: "slight_lean" },
      { preserveBackground: false },
      { framing: "mid" },
      { quality: "high" },
      { customPoseNote: "private pose notes" },
      { garmentSummary: "private garment context" },
    ]) {
      const result = await generatePose({ ...BASE, ...change });
      expect(result.cached).toBe(false);
      expect(result.cacheKey).not.toBe(base.cacheKey);
    }
    setComplexity("high");
    const updated = await generatePose();
    expect(updated).toMatchObject({ cached: false });
    expect(updated.cacheKey).not.toBe(base.cacheKey);
    expect(requests).toHaveLength(8);
    const rows = db.prepare("SELECT spec_json, prompt FROM preview_cache").all();
    expect(rows).toHaveLength(8);
    expect(JSON.parse(String(rows[0]?.spec_json))).toMatchObject({
      version: 2,
      kind: "pose_derive",
      posePreset: BASE.posePreset,
      preserveBackground: true,
      promptSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      references: [{ role: "pose_anchor", contentSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }],
    });
    for (const row of rows) expect(row.prompt).toBe("");
    expect(JSON.stringify(rows)).not.toMatch(
      /private pose notes|private garment context|base64|Image 1/,
    );
  });

  it("coalesces concurrent misses and allows a retry after a sanitized failure", async () => {
    const generate = vi
      .fn<ImageGenerator["generate"]>()
      .mockRejectedValueOnce(new Error("secret upstream payload"))
      .mockResolvedValue([{ mime: "image/png", base64: "dGVzdA==" }]);
    const { call, db, generatePose } = setup({ generate });
    expect(await call("preview.derivePose")).toEqual({
      status: "failed",
      message: "image_generation_failed",
      error: { code: "image_generation_failed", retryable: false },
    });
    expect(db.prepare("SELECT COUNT(*) AS count FROM preview_cache").get()?.count).toBe(0);
    const results = await Promise.all([generatePose(), generatePose()]);
    expect(results[0]).toMatchObject({ status: "succeeded", cached: false });
    expect(results[0].assetId).toBe(results[1].assetId);
    expect(generate).toHaveBeenCalledTimes(2);
  });
});
