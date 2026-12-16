import { MotionPresetId, MotionPreviewInput, type VideoGenPort } from "@freestyle/sdk";
import { describe, expect, it, vi } from "vitest";
import { buildMotionPrompt } from "../src/motion-prompts";
import { previewFixture } from "./preview-fixture";

const base = {
  startAssetId: "first",
  mode: "single_image_motion",
  motionPreset: "subtle_breeze",
} as const;

describe("motion preview", () => {
  it.each([
    ["subtle_breeze", "faint breeze"],
    ["slow_turn", "turn torso and hips"],
    ["casual_walk", "one relaxed step"],
    ["fabric_showcase", "fold recovery"],
  ] as const)(
    "writes the %s action within stable fit and identity locks",
    (motionPreset, action) => {
      expect(MotionPresetId.parse(motionPreset)).toBe(motionPreset);
      const prompt = buildMotionPrompt(MotionPreviewInput.parse({ ...base, motionPreset }));
      expect(prompt).toContain(action);
      expect(prompt).toContain("facial identity, body proportions, garment lengths");
      expect(prompt).toContain("no flicker, warping, or frame jumps");
      expect(prompt).toContain("as the first frame");
      expect(prompt.split(/\s+/u).length).toBeLessThan(100);
    },
  );

  it("is unavailable with configuration guidance when the provider is disabled", async () => {
    const { call } = await previewFixture();
    await expect(call("preview.estimateMotion", base)).resolves.toMatchObject({
      available: false,
      configured: false,
      reason: expect.stringContaining("[video]"),
    });
    await expect(call("preview.createMotion", base)).resolves.toMatchObject({
      status: "unavailable",
      available: false,
    });
    await expect(call("preview.getMotionJob", { jobId: "missing" })).resolves.toMatchObject({
      status: "failed",
      error: { code: "motion_job_not_found" },
    });
  });

  it("validates modes and ordered frames before estimating or queueing", async () => {
    const gen: VideoGenPort = {
      id: "test",
      model: "mock",
      cacheConfiguration: "one",
      supportedModes: ["single_image_motion", "first_last_frame_turn"],
      estimate: () => ({ minUsd: 1, maxUsd: 2, estimatedWaitSec: 15 }),
      generate: vi.fn(),
    };
    const { call, assets } = await previewFixture({}, { VideoGenPort: gen });
    const front = await assets.put(Buffer.from("front"), "image/jpeg");
    const side = await assets.put(Buffer.from("side"), "image/png");
    const video = await assets.put(Buffer.from("clip"), "video/mp4");
    const estimate = (payload: unknown) => call("preview.estimateMotion", payload);
    const turn = {
      ...base,
      startAssetId: front.id,
      mode: "first_last_frame_turn",
      motionPreset: "slow_turn",
    };
    await expect(estimate(base)).resolves.toMatchObject({
      available: false,
      error: { code: "motion_start_asset_not_found" },
    });
    await expect(estimate({ ...base, startAssetId: video.id })).resolves.toMatchObject({
      error: { code: "motion_start_asset_not_image" },
    });
    await expect(estimate(turn)).resolves.toMatchObject({
      error: { code: "motion_end_asset_required" },
    });
    await expect(estimate({ ...turn, endAssetId: "missing" })).resolves.toMatchObject({
      error: { code: "motion_end_asset_not_found" },
    });
    await expect(
      estimate({ ...base, startAssetId: front.id, endAssetId: side.id }),
    ).resolves.toMatchObject({
      error: { code: "motion_end_asset_unexpected" },
    });
    const forward = (await estimate({ ...turn, endAssetId: side.id })) as { cacheKey: string };
    expect(forward).toMatchObject({
      available: true,
      modeSupported: true,
      estimatedCostUsd: { min: 1, max: 2 },
      estimatedWaitSec: 15,
    });
    await expect(
      estimate({ ...turn, startAssetId: side.id, endAssetId: front.id }),
    ).resolves.not.toMatchObject({ cacheKey: forward.cacheKey });
    await expect(
      estimate({ ...turn, endAssetId: side.id, durationSec: 5 }),
    ).resolves.not.toMatchObject({ cacheKey: forward.cacheKey });
    await expect(
      estimate({ ...turn, endAssetId: side.id, customMotionNote: "Lean slightly." }),
    ).resolves.not.toMatchObject({ cacheKey: forward.cacheKey });
    expect(gen.generate).not.toHaveBeenCalled();

    const limited = await previewFixture(
      {},
      { VideoGenPort: { ...gen, supportedModes: ["single_image_motion"] } },
    );
    await expect(limited.call("preview.estimateMotion", turn)).resolves.toMatchObject({
      modeSupported: false,
      available: false,
      error: { code: "motion_mode_unsupported" },
    });
  });

  it("shares a queued job for concurrent identical requests and redacts background failures", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const generate = vi
      .fn<VideoGenPort["generate"]>()
      .mockImplementation(async (request, progress) => {
        await progress(53);
        await progress(18);
        await gate;
        throw new Error(
          `provider-secret ${request.prompt} ${Buffer.from(request.startImage.bytes).toString("base64")}`,
        );
      });
    const video: VideoGenPort = {
      id: "test",
      model: "mock",
      cacheConfiguration: "one",
      supportedModes: ["single_image_motion"],
      estimate: () => ({ minUsd: 0, maxUsd: 0, estimatedWaitSec: 1 }),
      generate,
    };
    const { assets, jobs, call } = await previewFixture({}, { VideoGenPort: video });
    try {
      const asset = await assets.put(Buffer.from("private-frame"), "image/png");
      const input = { ...base, startAssetId: asset.id, customMotionNote: "private note" };
      const start = () => call("preview.createMotion", input) as Promise<{ jobId: string }>;
      const [first, second] = await Promise.all([start(), start()]);
      expect(first).toMatchObject({ status: "queued", cached: false });
      expect(second).toEqual(first);
      const getJob = () => call("preview.getMotionJob", { jobId: first.jobId });
      await vi.waitFor(async () =>
        expect(await getJob()).toMatchObject({ status: "running", progress: 53 }),
      );
      release();
      await vi.waitFor(async () =>
        expect(await getJob()).toMatchObject({
          status: "failed",
          error: { code: "motion_generation_failed", retryable: false },
        }),
      );
      expect(generate).toHaveBeenCalledTimes(1);
      const stored = JSON.stringify(await jobs.get(first.jobId));
      expect(stored).not.toMatch(/provider-secret|private note|cHJpdmF0ZS1mcmFtZQ==/u);
    } finally {
      release();
    }
  });
});
