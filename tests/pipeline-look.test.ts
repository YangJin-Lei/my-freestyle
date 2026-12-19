import { expect, it, vi } from "vitest";
import {
  type Ctx,
  ImageCap,
  type ImageGenerator,
  type ImageRequest,
  type LLMProvider,
} from "../packages/core/src/index";
import { createHttpApp } from "../packages/interface-http/src/index";
import { previewFixture } from "../packages/module-preview/test/preview-fixture";
import { createConfirmationIssuer } from "../packages/platform/src/index";

async function setup(failAt = 0, complete?: LLMProvider["complete"]) {
  const sent: ImageRequest[] = [];
  const generator: ImageGenerator = {
    id: "openrouter",
    model: "openai/gpt-image-2.6-sunburst",
    capabilities: new Set([ImageCap.MultiReference]),
    maxReferences: 4,
    dataLeavesDevice: false,
    dataClasses: new Set(),
    generate: async (request) => {
      sent.push(request);
      if (sent.length === failAt) throw new Error("provider interrupted");
      return [
        { mime: "image/png", base64: Buffer.from(`render-${sent.length}`).toString("base64") },
      ];
    },
    submit: async () => ({ id: "unused", adapterId: "test" }),
    poll: async () => ({ status: "pending" }),
  };
  const { registry, assets } = await previewFixture(undefined, {
    ImageGenerator: generator,
    LLMProvider: complete && { id: "test-director", dataLeavesDevice: false, complete },
    FitEvaluatorPort: {
      scoreCandidates: async () => ({
        recommendedVariantIndex: 1,
        candidates: [0, 1].map((variantIndex) => ({
          variantIndex,
          objectiveScore: {
            overall: 85 + variantIndex * 5,
            faceStability: 90,
            backgroundStability: 90,
            verdict: "stable",
            notes: [],
          },
        })),
      }),
      composeVisualGuide: async () => ({
        imageBase64: Buffer.from("guide").toString("base64"),
        mime: "image/png",
      }),
    },
  });
  const ctx: Ctx = {
    now: () => new Date(),
    emit: () => undefined,
    call: async (id, input) => (id === "profile.get" ? {} : registry.call(id, input, ctx)),
  };
  const { id: originalSubjectAssetId } = await assets.put(Buffer.from("original"), "image/png");
  const garment = await assets.put(Buffer.from("garment"), "image/png");
  const stage1 = {
    referenceAssetIds: [garment.id],
    quality: "medium",
    calibration: {
      photo: { imageWidth: 1024, imageHeight: 1536 },
      anchors: { headTopY: 0.016, footBottomY: 0.957, shoulderY: 0.188, waistY: 0.45, hipY: 0.53 },
      body: { heightCm: 177, chestCm: 96, shoulderCm: 44 },
      garment: { garmentLengthCm: 68, garmentShoulderCm: 48, garmentChestCm: 116 },
    },
  };
  const look = {
    originalSubjectAssetId,
    stage1,
    scenePresetId: "city_overcast_street",
    quality: "medium",
    sourceDimensions: { width: 1024, height: 1536 },
  };
  const estimate = (input: unknown) => ctx.call("preview.estimateLook", input);
  const generate = (input: unknown) => ctx.call("preview.generateLook", input);
  return { ctx, registry, assets, look, estimate, generate, sent };
}
const chain = "chain_stage1_then_stage2";
const reuse = "reuse_anchor_stage2_only";
const zero = { min: 0, max: 0 };

it("plans two fresh freestyle images once after confirmation, ignoring manual direction and reusing the fitted anchor", async () => {
  const shot = {
    setting: "marsh at dawn",
    pose: "looking up",
    lighting: "soft side light",
    mood: "quiet",
    camera: "eye level",
  };
  const complete = vi.fn<LLMProvider["complete"]>().mockResolvedValue(
    JSON.stringify([
      shot,
      {
        ...shot,
        setting: "riverside arcade",
        pose: "turning to follow a sound",
        mood: "curious",
      },
    ]),
  );
  const { look, estimate, generate, sent } = await setup(0, complete);
  const input = {
    ...look,
    posePreset: "ai_freestyle",
    candidateCount: 2,
    scenePresetId: "deleted_scene",
    preserveBackground: true,
    customPoseNote: "manual-only",
    garmentSummary: "short denim jacket",
  };
  await expect(estimate(input)).resolves.toMatchObject({
    configured: true,
    creativePlanner: "llm",
    cacheHit: false,
  });
  expect(complete).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  await expect(generate(input)).resolves.toMatchObject({
    status: "succeeded",
    result: { cached: false },
  });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(JSON.parse(complete.mock.calls[0]?.[0][1]?.content ?? "")).toEqual({
    count: 2,
    crop: "full body",
    outfit: "short denim jacket",
  });
  expect(sent).toHaveLength(3);
  const prompts = sent.slice(1).map((request) => request.prompt);
  expect(prompts).toEqual(
    expect.arrayContaining([
      expect.stringContaining(shot.setting),
      expect.stringContaining("riverside arcade"),
    ]),
  );
  for (const prompt of prompts) {
    expect(prompt).toContain("Image 2 strictly locks facial identity");
    expect(prompt).toContain("hem coverage");
    expect(prompt).toContain("contact shadows");
    expect(prompt).not.toMatch(
      /manual-only|Keep Image 1's background|neutral-gray studio|50mm or 85mm/,
    );
  }
  await expect(estimate(input)).resolves.toMatchObject({
    cacheHit: false,
    pipelineTrace: [
      { stage: "stage1", cached: true },
      { stage: "stage2", cached: false },
    ],
  });
  expect(complete).toHaveBeenCalledTimes(1);
  await generate(input);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(5);
});

it("lets the image model direct a subject-only shoot without an LLM or after unusable plans", async () => {
  for (const complete of [
    undefined,
    async () => "malformed",
    async () => {
      throw new Error("private error");
    },
  ]) {
    const { look, estimate, generate, sent } = await setup(0, complete);
    const input = {
      mode: "subject_only",
      originalSubjectAssetId: look.originalSubjectAssetId,
      posePreset: "ai_freestyle",
      framing: "mid",
      scenePresetId: "minimal_studio",
    };
    await expect(estimate(input)).resolves.toMatchObject({
      creativePlanner: complete ? "llm" : "image",
    });
    const result = await generate(input);
    expect(result).toMatchObject({
      status: "succeeded",
      ...(complete && { pipelineTrace: [{ warnings: ["freestyle_image_directed"] }] }),
    });
    expect(JSON.stringify(result)).not.toContain("private error");
    expect(sent[0]?.references).toHaveLength(1);
    expect(sent[0]?.prompt).toContain("Invent a new location");
    expect(sent[0]?.prompt).toContain("entire original outfit");
    expect(sent[0]?.prompt).toContain("Do not invent legs or feet");
    expect(sent[0]?.prompt).not.toMatch(/Image 2|neutral-gray studio|Ground feet/);
  }
});

it("does not use a configured director for manual scenes", async () => {
  const complete = vi.fn<LLMProvider["complete"]>();
  const { look, generate } = await setup(0, complete);
  await expect(generate(look)).resolves.toMatchObject({ status: "succeeded" });
  expect(complete).not.toHaveBeenCalled();
});

it("keeps the winning B anchor on a fully cached repeat", async () => {
  const { look, generate, estimate, sent } = await setup();
  const input = { ...look, stage1: { ...look.stage1, candidateCount: 2 } };
  await expect(generate(input)).resolves.toMatchObject({
    status: "succeeded",
    resolvedAnchor: { label: "B" },
  });
  await expect(estimate(input)).resolves.toMatchObject({
    estimatedCostUsd: zero,
    resolvedAnchor: { label: "B" },
  });
  expect(sent).toHaveLength(3);
});

it("quotes three then two references, reuses v2 and refuses a stale explicit anchor", async () => {
  const { sent, look, estimate, generate, assets } = await setup();
  await expect(estimate(look)).resolves.toMatchObject({
    route: chain,
    estimatedCostUsd: { min: 0.111, max: 0.142 },
    pipelineTrace: [
      { stage: "stage1", cached: false, estimatedCostUsd: { max: 0.079 } },
      { stage: "stage2", cached: false, estimatedCostUsd: { max: 0.063 } },
    ],
  });
  expect(sent).toHaveLength(0);
  const output = (await generate(look)) as { resolvedAnchor: { assetId: string } };
  expect(output).toMatchObject({
    route: chain,
    status: "succeeded",
    result: { status: "succeeded", cached: false },
  });
  const anchorResultAssetId = output.resolvedAnchor.assetId;
  expect(sent[0]?.execution?.complexity).toBe("low");
  expect(sent[0]?.references?.[2]?.role).toBe("visual_guide");
  expect(sent[1]?.references?.map((r) => r.id)).toEqual([
    anchorResultAssetId,
    look.originalSubjectAssetId,
  ]);
  expect(sent[1]?.prompt).toContain("Muted city street");
  await expect(estimate(look)).resolves.toMatchObject({ cacheHit: true, estimatedCostUsd: zero });
  await expect(generate(look)).resolves.toMatchObject({
    route: chain,
    pipelineTrace: [
      { cached: true, elapsedMs: 0, estimatedCostUsd: zero },
      { cached: true, estimatedCostUsd: zero },
    ],
  });
  expect(sent).toHaveLength(2);
  const next = { ...look, anchorResultAssetId, scenePresetId: "park_dappled_shade" };
  await expect(estimate(next)).resolves.toMatchObject({
    route: reuse,
    estimatedCostUsd: { max: 0.063 },
  });
  await expect(generate({ ...next, stage1: undefined })).resolves.toMatchObject({
    route: reuse,
    status: "succeeded",
  });
  expect(sent).toHaveLength(3);
  const guide = await assets.put(Buffer.from("user guide"), "image/png");
  const changed = { ...next, stage1: { ...next.stage1, visualGuideAssetId: guide.id } };
  await expect(estimate(changed)).resolves.toMatchObject({ route: chain, cacheHit: false });
  await expect(generate(changed)).resolves.toMatchObject({ route: chain, status: "succeeded" });
  expect(sent[3]?.references?.[2]?.uri).toContain(Buffer.from("user guide").toString("base64"));
  expect(sent).toHaveLength(5);
});

it("routes subject_only with just the original, including when stale stage1 fields are present", async () => {
  const { sent, look, estimate, generate } = await setup();
  const input = { ...look, mode: "subject_only", anchorResultAssetId: "unused" };
  await expect(estimate(input)).resolves.toMatchObject({
    route: "subject_only_stage2",
    estimatedCostUsd: { max: 0.053 },
  });
  await expect(generate(input)).resolves.toMatchObject({
    route: "subject_only_stage2",
    resolvedAnchor: { assetId: look.originalSubjectAssetId },
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]?.references?.map((r) => r.id)).toEqual([look.originalSubjectAssetId]);
  expect(sent[0]?.prompt).toContain("entire original outfit");
  expect(sent[0]?.prompt).not.toContain("Image 2");
  await expect(estimate(input)).resolves.toMatchObject({ cacheHit: true, estimatedCostUsd: zero });
});

it("preflights bad scenes and stops after a failed first step", async () => {
  const { generate, look, sent } = await setup(1);
  await expect(generate({ ...look, scenePresetId: "missing" })).resolves.toMatchObject({
    status: "failed",
    error: { code: "preview_scene_preset_not_found" },
  });
  expect(sent).toHaveLength(0);
  await expect(generate(look)).resolves.toMatchObject({
    status: "failed",
    pipelineTrace: [{ stage: "stage1" }],
  });
  expect(sent).toHaveLength(1);
});

it("changes only stage two when editing an outfit's custom scene", async () => {
  const { ctx, look, sent, estimate, generate } = await setup();
  const scene = { name: "湖畔", promptText: "湖边日落" };
  const { id } = (await ctx.call("preview.saveCustomScene", scene)) as { id: string };
  const input = {
    ...look,
    scenePresetId: id,
    posePreset: "walking_stride",
    stage1: {
      scene: "outfit",
      quality: "medium",
      outfitItems: [{ slot: "top", assetId: look.stage1.referenceAssetIds[0] }],
    },
  };
  await expect(generate(input)).resolves.toMatchObject({ status: "succeeded" });
  expect(sent[1]?.prompt).toContain("natural step");
  expect(sent[1]?.prompt).toContain("湖边日落");
  await ctx.call("preview.saveCustomScene", { ...scene, id, promptText: "湖面晨雾" });
  await expect(estimate(input)).resolves.toMatchObject({
    pipelineTrace: [{ cached: true, estimatedCostUsd: zero }, { cached: false }],
  });
  await expect(generate(input)).resolves.toMatchObject({ status: "succeeded" });
  expect(sent[2]?.prompt).toContain("湖面晨雾");
  expect(sent).toHaveLength(3);
});

it("retains the paid anchor after stage two fails", async () => {
  const { generate, look, sent, estimate } = await setup(2);
  await expect(generate(look)).resolves.toMatchObject({
    status: "failed",
    resolvedAnchor: { assetId: expect.any(String) },
    result: { status: "failed" },
  });
  await expect(estimate(look)).resolves.toMatchObject({ estimatedCostUsd: { max: 0.063 } });
  expect(sent).toHaveLength(2);
});

it("consumes one capability-bound token for both steps and blocks replay", async () => {
  const { ctx, registry, assets, look, sent } = await setup();
  const confirmations = createConfirmationIssuer();
  const app = createHttpApp({ ctx, registry, assets, confirmations, modules: [], packs: [] });
  const post = (confirmToken?: string) =>
    app.request("http://127.0.0.1:3456/api/capabilities/preview.generateLook", {
      method: "POST",
      headers: { Host: "127.0.0.1:3456", "Content-Type": "application/json" },
      body: JSON.stringify({ ...look, confirmToken }),
    });
  expect((await post()).status).toBe(403);
  expect((await post(confirmations.issue("preview.generate").token)).status).toBe(403);
  expect(sent).toHaveLength(0);
  const token = confirmations.issue("preview.generateLook").token;
  expect(await (await post(token)).json()).toMatchObject({ status: "succeeded" });
  expect((await post(token)).status).toBe(403);
  expect(sent).toHaveLength(2);
});
