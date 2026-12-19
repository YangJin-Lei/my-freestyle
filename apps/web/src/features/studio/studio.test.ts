import { describe, expect, it } from "vitest";
import { toGalleryBatchItem } from "./gallery/StudioOutputsModal";
import {
  applyWinnerToOutputBatch,
  buildStudioApparelPayload,
  buildStudioMotionCreatePayload,
  buildStudioOutfitPayload,
  buildStudioPoseDerivePayload,
  completeOutputBatch,
  computeStageTransitionKind,
  createRunningOutputBatch,
  evaluateMotionJobPoll,
  formatPreferenceSummaryLine,
  normalizePreviewCandidates,
  prependOutputBatch,
  resolveStageAfterBatchComplete,
  resolveStageAfterPromoteCandidate,
} from "./studioPayloads";
import { DEFAULT_STUDIO_SCENE_PRESETS } from "./types";
import {
  createHistoryState,
  currentHistorySnapshot,
  pushHistorySnapshot,
  redoHistoryState,
  type StudioHistorySnapshot,
  undoHistoryState,
} from "./useStudioHistory";

const BASE_SNAPSHOT: StudioHistorySnapshot = {
  tab: "apparel",
  stageView: "subject",
  framing: "full",
  showGuides: true,
  compareOriginal: false,
  selectedSize: "M",
  garmentLengthCm: 65,
  garmentShoulderCm: 45,
  garmentChestCm: 106,
  fitStyle: "regular",
  fabric: "纯棉",
  selectedOutfitItemIds: [],
  activePosePreset: "three_quarter_turn",
};

describe("useStudioHistory reducer", () => {
  it("支持 push / undo / redo 与新分支截断 redo 尾部并忽略连续重复快照", () => {
    const s0 = createHistoryState(BASE_SNAPSHOT);
    expect(pushHistorySnapshot(s0, { ...BASE_SNAPSHOT }).entries).toHaveLength(1);

    const s1 = pushHistorySnapshot(s0, { ...BASE_SNAPSHOT, garmentLengthCm: 76 });
    const s2 = pushHistorySnapshot(s1, {
      ...BASE_SNAPSHOT,
      garmentLengthCm: 76,
      stageView: "anchor",
    });
    expect(s2.index).toBe(2);

    const u1 = undoHistoryState(s2);
    expect(currentHistorySnapshot(u1).stageView).toBe("subject");
    expect(currentHistorySnapshot(u1).garmentLengthCm).toBe(76);

    const u2 = undoHistoryState(u1);
    expect(currentHistorySnapshot(u2).garmentLengthCm).toBe(65);
    expect(undoHistoryState(u2).index).toBe(0);

    const branch = pushHistorySnapshot(u2, { ...BASE_SNAPSHOT, framing: "mid" });
    expect(branch.entries).toHaveLength(2);
    expect(currentHistorySnapshot(branch).framing).toBe("mid");
    expect(redoHistoryState(branch).index).toBe(1);

    const redone = redoHistoryState(u2);
    expect(currentHistorySnapshot(redone).garmentLengthCm).toBe(76);
  });
});

describe("Studio shared-contract payload builders", () => {
  it("构造一阶段单品试穿载荷并与 ApparelPage 共享契约字段一致", () => {
    const payload = buildStudioApparelPayload({
      subjectAssetId: "asset-subject",
      garmentAssetId: "asset-shirt",
      garmentRefRole: "garment",
      title: "重磅工装夹克",
      selectedSize: "L",
      sizeSource: "manual",
      garmentLengthCm: 76,
      garmentShoulderCm: 48,
      garmentChestCm: 114,
      sleeveLengthCm: 64,
      fitStyle: "oversized",
      fabric: "纯棉斜纹",
      effectiveHeightCm: 175,
      width: 1080,
      height: 1920,
      forceRefresh: true,
    });

    expect(payload.scene).toBe("apparel");
    expect(payload.subjectAssetId).toBe("asset-subject");
    expect(payload.referenceAssetIds).toEqual(["asset-shirt"]);
    expect(payload.referenceRoles).toEqual([
      { assetId: "asset-subject", role: "subject", label: "本人照" },
      { assetId: "asset-shirt", role: "garment", label: "重磅工装夹克" },
    ]);
    expect(payload.hasCompositeBase).toBe(false);
    expect(payload.effectiveHeightCm).toBe(175);
    expect(payload.garment).toEqual({
      fit: "oversized",
      fabric: "纯棉斜纹",
      selectedSize: "L",
      sizeSource: "manual",
      garmentLengthCm: 76,
      garmentShoulderCm: 48,
      garmentChestCm: 114,
      sleeveLengthCm: 64,
    });
    expect(payload.forceRefresh).toBe(true);
  });

  it("构造一阶段综合搭配载荷并统一透传 layout / placement / fit / fabric", () => {
    const payload = buildStudioOutfitPayload({
      subjectAssetId: "asset-subject",
      compositeAssetId: "asset-composite",
      effectiveHeightCm: 175,
      layers: [
        {
          item: {
            id: "top-1",
            category: "top",
            title: "牛津衬衫",
            assetId: "asset-top",
            measurements: { lengthCm: 72, chestCm: 108, shoulderWidthCm: 46, sleeveLengthCm: 61 },
            tags: ["regular", "牛津纺"],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          layout: { centerX: 0.5, topY: 0.21, widthRatio: 0.36, heightRatio: 0.33 },
        },
      ],
    });

    expect(payload.scene).toBe("outfit");
    expect(payload.hasCompositeBase).toBe(true);
    expect(payload.compositeAssetId).toBe("asset-composite");
    expect(payload.outfitItems?.[0]).toEqual({
      slot: "top",
      title: "牛津衬衫",
      assetId: "asset-top",
      sleeveLengthCm: 61,
      fit: "regular",
      fabric: "牛津纺",
      layout: { centerX: 0.5, topY: 0.21, widthRatio: 0.36, heightRatio: 0.33 },
      measurements: { lengthCm: 72, chestCm: 108, shoulderWidthCm: 46, sleeveLengthCm: 61 },
      placement: { x: 0.5, y: 0.21, widthRatio: 0.36, heightRatio: 0.33 },
    });
  });

  it("构造二阶段 derivePosePreview 载荷严格透传 scenePresetId 等共享字段", () => {
    const payload = buildStudioPoseDerivePayload({
      anchorResultAssetId: "asset-anchor-stage1",
      originalSubjectAssetId: "asset-subject",
      posePreset: "three_quarter_turn",
      customPoseNote: "  右手自然插兜  ",
      framing: "full",
      preserveBackground: false,
      scenePresetId: "minimal_studio",
      garmentSummary: "工装夹克 · 76cm",
      sourceDimensions: { width: 1080, height: 1920 },
      quality: "medium",
      forceRefresh: false,
    });

    expect(payload).toEqual({
      anchorResultAssetId: "asset-anchor-stage1",
      originalSubjectAssetId: "asset-subject",
      posePreset: "three_quarter_turn",
      customPoseNote: "右手自然插兜",
      framing: "full",
      preserveBackground: false,
      scenePresetId: "minimal_studio",
      garmentSummary: "工装夹克 · 76cm",
      sourceDimensions: { width: 1080, height: 1920 },
      quality: "medium",
      forceRefresh: false,
    });
  });

  it("六个默认内置场景 ID 与后端顺序严格对齐", () => {
    expect(DEFAULT_STUDIO_SCENE_PRESETS.map((scene) => scene.id)).toEqual([
      "keep_original",
      "minimal_studio",
      "city_overcast_street",
      "cafe_window_daylight",
      "park_dappled_shade",
      "blue_hour_avenue",
    ]);
  });

  it("一阶段与二阶段载荷正确透传 candidateCount=2、abMode 与 compareGarment", () => {
    const apparelAB = buildStudioApparelPayload({
      subjectAssetId: "asset-subject",
      garmentAssetId: "asset-jacket",
      garmentRefRole: "garment",
      title: "重磅外套",
      selectedSize: "M",
      garmentLengthCm: 66,
      garmentShoulderCm: 45,
      garmentChestCm: 106,
      candidateCount: 2,
      abMode: "compare_spec",
      compareGarment: {
        selectedSize: "L",
        fit: "oversized",
        garmentLengthCm: 70,
        garmentChestCm: 114,
      },
    });

    expect(apparelAB.candidateCount).toBe(2);
    expect(apparelAB.abMode).toBe("compare_spec");
    expect(apparelAB.compareGarment).toEqual({
      selectedSize: "L",
      fit: "oversized",
      garmentLengthCm: 70,
      garmentChestCm: 114,
    });

    const poseAB = buildStudioPoseDerivePayload({
      anchorResultAssetId: "asset-anchor",
      posePreset: "hands_in_pockets",
      scenePresetId: "keep_original",
      preserveBackground: true,
      candidateCount: 2,
      abMode: "same_spec",
      compareGarment: { selectedSize: "L", garmentLengthCm: 70 },
    });

    expect(poseAB.candidateCount).toBe(2);
    expect(poseAB.abMode).toBe("same_spec");
    expect(poseAB.scenePresetId).toBe("keep_original");
    expect(poseAB.compareGarment).toEqual({ selectedSize: "L", garmentLengthCm: 70 });
  });

  it("构造三阶段 MotionCreatePayload 并准确切换单图微动与首尾帧模式", () => {
    const single = buildStudioMotionCreatePayload({
      startAssetId: "anchor-1",
      endAssetId: "pose-45",
      mode: "single_image_motion",
      motionPreset: "subtle_breeze",
      durationSec: 3,
      customMotionNote: "  自然呼吸  ",
      forceRefresh: false,
    });
    expect(single).toEqual({
      startAssetId: "anchor-1",
      mode: "single_image_motion",
      motionPreset: "subtle_breeze",
      durationSec: 3,
      customMotionNote: "自然呼吸",
      forceRefresh: false,
    });

    const turn = buildStudioMotionCreatePayload({
      startAssetId: "anchor-1",
      endAssetId: "pose-45",
      mode: "first_last_frame_turn",
      motionPreset: "slow_turn",
      durationSec: 5,
      forceRefresh: true,
    });
    expect(turn).toEqual({
      startAssetId: "anchor-1",
      endAssetId: "pose-45",
      mode: "first_last_frame_turn",
      motionPreset: "slow_turn",
      durationSec: 5,
      forceRefresh: true,
    });
  });

  it("三阶段轮询状态机正确区分 continue / succeeded / failed / unavailable", () => {
    expect(evaluateMotionJobPoll({ jobId: "j1", status: "queued" })).toBe("continue");
    expect(evaluateMotionJobPoll({ jobId: "j1", status: "running" })).toBe("continue");
    expect(evaluateMotionJobPoll({ jobId: "j1", status: "succeeded", assetId: "m1" })).toBe(
      "succeeded",
    );
    expect(evaluateMotionJobPoll({ jobId: "j1", status: "failed", message: "err" })).toBe("failed");
    expect(evaluateMotionJobPoll({ jobId: "j1", status: "unavailable", available: false })).toBe(
      "unavailable",
    );
    expect(evaluateMotionJobPoll({ jobId: "j1", status: "running", available: false })).toBe(
      "unavailable",
    );
  });

  it("同姿势切换启用扫描 wipe，跨姿势与动图切换平滑 crossfade，双试衣间共用同一控制器状态语义", () => {
    expect(computeStageTransitionKind("subject", "anchor")).toBe("wipe");
    expect(computeStageTransitionKind("anchor", "subject")).toBe("wipe");
    expect(computeStageTransitionKind("anchor", "three_quarter_turn")).toBe("crossfade");
    expect(computeStageTransitionKind("anchor", "motion")).toBe("crossfade");
    expect(computeStageTransitionKind("three_quarter_turn", "hands_in_pockets")).toBe("crossfade");
    expect(computeStageTransitionKind("anchor", "anchor")).toBe("none");
  });

  it("非覆盖状态机：新批次落入 outputBatches 且不覆盖舞台，直到显式提权或选优", () => {
    const runningBatch = createRunningOutputBatch({
      batchId: "temp-batch-1",
      stage: "apparel",
      title: "羊绒大衣 · A/B 对比",
      createdAt: 1700000000000,
      meta: {
        scene: "apparel",
        abMode: "compare_spec",
        candidateCount: 2,
        garmentSummary: "羊绒大衣 · 108cm",
      },
    });
    const listAfterStart = prependOutputBatch([], runningBatch);
    expect(listAfterStart).toHaveLength(1);
    expect(listAfterStart[0]?.status).toBe("running");

    const candA = {
      variantIndex: 0,
      label: "A" as const,
      specLabel: "M",
      assetId: "asset-cand-a",
      url: "/api/assets/asset-cand-a",
      objectiveScore: {
        overall: 86,
        backgroundStability: 88,
        faceStability: 90,
        verdict: "acceptable" as const,
        notes: [],
      },
    };
    const candB = {
      variantIndex: 1,
      label: "B" as const,
      specLabel: "L",
      assetId: "asset-cand-b",
      url: "/api/assets/asset-cand-b",
      objectiveScore: {
        overall: 92,
        backgroundStability: 94,
        faceStability: 93,
        verdict: "stable" as const,
        badge: "objectively_stabler" as const,
        notes: [],
      },
    };

    const completed = completeOutputBatch(listAfterStart, "temp-batch-1", {
      resolvedBatchId: "server-batch-1",
      status: "succeeded",
      candidates: [candA, candB],
      recommendedVariantIndex: 1,
      evaluatorStatus: "scored",
    });
    expect(completed.incrementUnread).toBe(true);
    expect(completed.updatedBatch?.batchId).toBe("server-batch-1");
    expect(completed.updatedBatch?.status).toBe("succeeded");
    expect(completed.updatedBatch?.candidates).toHaveLength(2);
    if (!completed.updatedBatch) {
      throw new Error("expected completed batch");
    }

    // Stage remains untouched after completion
    const initialStage = {
      stageView: "subject" as const,
      anchor: undefined,
      derivedPoses: {},
    };
    const afterCompleteStage = resolveStageAfterBatchComplete(initialStage, completed.updatedBatch);
    expect(afterCompleteStage.stageView).toBe("subject");
    expect(afterCompleteStage.anchor).toBeUndefined();

    // Selecting A/B winner persists winnerAssetId & winnerReasons without forcing stage override
    const afterWinner = applyWinnerToOutputBatch(
      completed.batches,
      "server-batch-1",
      candB.assetId,
      ["better_fit", "accurate_length"],
    );
    expect(afterWinner.updatedBatch?.winnerAssetId).toBe("asset-cand-b");
    expect(afterWinner.updatedBatch?.winnerReasons).toEqual(["better_fit", "accurate_length"]);
    if (!afterWinner.updatedBatch) {
      throw new Error("expected updated winner batch");
    }

    // Explicit promoteCandidateToAnchor updates anchor & stageView
    const afterPromote = resolveStageAfterPromoteCandidate(
      afterCompleteStage,
      afterWinner.updatedBatch,
      candB,
    );
    expect(afterPromote.stageView).toBe("anchor");
    expect(afterPromote.anchor?.assetId).toBe("asset-cand-b");

    // Stage 2 pose promotion switches pose view without erasing Stage 1 anchor
    const poseBatch = createRunningOutputBatch({
      batchId: "pose-batch-1",
      stage: "pose",
      title: "45° 侧身转身 · minimal_studio",
      meta: {
        posePreset: "three_quarter_turn",
        scenePresetId: "minimal_studio",
      },
    });
    const poseCand = {
      variantIndex: 0,
      assetId: "asset-pose-45",
      url: "/api/assets/asset-pose-45",
    };
    const afterPosePromote = resolveStageAfterPromoteCandidate(afterPromote, poseBatch, poseCand);
    expect(afterPosePromote.stageView).toBe("three_quarter_turn");
    expect(afterPosePromote.anchor?.assetId).toBe("asset-cand-b");
    expect(afterPosePromote.derivedPoses.three_quarter_turn?.assetId).toBe("asset-pose-45");

    expect(
      formatPreferenceSummaryLine(
        {
          totalSelections: 4,
          source: "ts_fallback",
          preferredFit: "oversized",
          chestEaseBiasCm: 2,
          lengthBiasCm: 2,
          topReasons: [{ code: "better_fit", count: 3 }],
          summaryZh: "已学习 4 次选优：外套偏宽松 +2cm",
          summaryEn: "Learned 4 selections: oversized +2cm",
        },
        "zh-CN",
      ),
    ).toBe("已学习 4 次选优：外套偏宽松 +2cm");

    expect(
      formatPreferenceSummaryLine(
        {
          totalSelections: 4,
          source: "ts_fallback",
          preferredFit: "oversized",
          chestEaseBiasCm: 2,
          lengthBiasCm: 2,
          topReasons: [{ code: "better_fit", count: 3 }],
          summaryZh: "已学习 4 次选优：外套偏宽松 +2cm",
          summaryEn: "Learned 4 selections: oversized +2cm",
        },
        "en-US",
      ),
    ).toBe("Learned 4 selections: oversized +2cm");

    // Partial candidateCount=2 success: candidate A failed, top-level assetId/url omitted, only candidate B present
    const partialCandidates = normalizePreviewCandidates({
      status: "succeeded",
      batchId: "batch-partial-b",
      provider: "openrouter",
      evaluatorStatus: "skipped",
      cached: false,
      prompt: "test prompt",
      candidates: [
        {
          variantIndex: 1,
          label: "B",
          specLabel: "方案 B (L)",
          assetId: "asset-only-b",
          url: "/api/assets/asset-only-b",
          mime: "image/png",
          cached: false,
        },
      ],
    });
    expect(partialCandidates).toHaveLength(1);
    expect(partialCandidates[0]?.variantIndex).toBe(1);
    expect(partialCandidates[0]?.label).toBe("B");
    expect(partialCandidates[0]?.assetId).toBe("asset-only-b");

    const motionBatch = createRunningOutputBatch({
      batchId: "motion-batch-1",
      stage: "motion",
      title: "Motion Test",
      meta: { mime: "video/mp4" },
    });
    const completedMotion = completeOutputBatch([motionBatch], "motion-batch-1", {
      status: "succeeded",
      candidates: [
        {
          variantIndex: 0,
          label: "A",
          assetId: "asset-video-1",
          url: "/api/assets/asset-video-1",
          mime: "video/mp4",
        },
      ],
    }).updatedBatch;
    if (!completedMotion) {
      throw new Error("expected completed motion batch");
    }
    const adaptedMotion = toGalleryBatchItem(completedMotion);
    expect(adaptedMotion.candidates[0]?.isVideo).toBe(true);
    expect(toGalleryBatchItem(afterWinner.updatedBatch).candidates[0]?.isVideo).toBe(false);
  });
});
