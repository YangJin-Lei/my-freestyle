import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../../../lib/i18n";
import {
  canPromoteToAnchor,
  filterGalleryBatches,
  formatScoreMetric,
  isCandidateObjectivelyStabler,
  isCandidateWinner,
  resolveInitialFocusIndex,
  resolveLightboxMode,
  resolvePrimaryCandidate,
} from "./galleryUtils";
import { StudioABLightbox } from "./StudioABLightbox";
import { StudioOutputsGallery } from "./StudioOutputsGallery";
import { type GalleryBatchItem, PREFERENCE_REASON_CODES } from "./types";

const STAGE1_AB_BATCH: GalleryBatchItem = {
  batchId: "batch-apparel-1",
  stage: "apparel",
  title: "重磅工装夹克 · M vs L",
  createdAt: "2026-12-16T08:30:00.000Z",
  status: "succeeded",
  recommendedVariantIndex: 1,
  evaluatorStatus: "scored",
  winnerAssetId: "asset-b1",
  winnerReasons: ["better_fit", "better_face"],
  candidates: [
    {
      variantIndex: 0,
      label: "A",
      specLabel: "M · 66cm",
      assetId: "asset-a1",
      url: "/api/assets/asset-a1",
      mime: "image/png",
      cached: false,
      width: 1024,
      height: 1536,
      objectiveScore: {
        overall: 0.82,
        faceStability: 0.84,
        faceCosineSimilarity: 0.894,
        faceEngine: "arcface",
        backgroundStability: 0.88,
        garmentCoverageScore: 0.81,
        verdict: "acceptable",
        notes: [],
      },
    },
    {
      variantIndex: 1,
      label: "B",
      specLabel: "L · 70cm",
      assetId: "asset-b1",
      url: "/api/assets/asset-b1",
      mime: "image/png",
      cached: true,
      width: 1024,
      height: 1536,
      objectiveScore: {
        overall: 0.94,
        faceStability: 0.95,
        backgroundStability: 0.93,
        garmentCoverageScore: 0.92,
        verdict: "stable",
        badge: "objectively_stabler",
        notes: [],
      },
    },
  ],
};

const STAGE1_OUTFIT_RUNNING: GalleryBatchItem = {
  batchId: "batch-outfit-running",
  stage: "outfit",
  title: "牛津衬衫 + 直筒西裤",
  createdAt: "2026-12-16T08:35:00.000Z",
  status: "running",
  progress: 64,
  candidates: [],
};

const STAGE2_POSE_BATCH: GalleryBatchItem = {
  batchId: "batch-pose-1",
  stage: "pose",
  title: "45° 侧身转身 · 极简棚拍灰底",
  createdAt: "2026-12-16T08:40:00.000Z",
  status: "succeeded",
  candidates: [
    {
      variantIndex: 0,
      label: "A",
      assetId: "asset-pose-a",
      url: "/api/assets/asset-pose-a",
      mime: "image/png",
      cached: false,
    },
  ],
};

const STAGE3_MOTION_BATCH: GalleryBatchItem = {
  batchId: "batch-motion-1",
  stage: "motion",
  title: "微风轻拂 · 3s",
  createdAt: "2026-12-16T08:45:00.000Z",
  status: "succeeded",
  candidates: [
    {
      variantIndex: 0,
      label: "A",
      assetId: "asset-motion-1",
      url: "/api/assets/asset-motion-1.mp4",
      mime: "video/mp4",
      cached: false,
      isVideo: true,
    },
  ],
};

const ALL_BATCHES: readonly GalleryBatchItem[] = [
  STAGE1_AB_BATCH,
  STAGE1_OUTFIT_RUNNING,
  STAGE2_POSE_BATCH,
  STAGE3_MOTION_BATCH,
];

describe("gallery filtering & selection helpers", () => {
  it("支持全量 / 一阶段 / 二阶段 / 三阶段分类过滤与仅看 A/B 筛选", () => {
    expect(filterGalleryBatches(ALL_BATCHES, "all", false)).toHaveLength(4);
    expect(filterGalleryBatches(ALL_BATCHES, "stage1", false).map((b) => b.batchId)).toEqual([
      "batch-apparel-1",
      "batch-outfit-running",
    ]);
    expect(filterGalleryBatches(ALL_BATCHES, "stage2", false).map((b) => b.batchId)).toEqual([
      "batch-pose-1",
    ]);
    expect(filterGalleryBatches(ALL_BATCHES, "stage3", false).map((b) => b.batchId)).toEqual([
      "batch-motion-1",
    ]);
    expect(filterGalleryBatches(ALL_BATCHES, "all", true).map((b) => b.batchId)).toEqual([
      "batch-apparel-1",
    ]);
    expect(filterGalleryBatches(ALL_BATCHES, "stage2", true)).toHaveLength(0);
  });

  it("准确判定 A/B 胜出标记、客观更稳标记与默认主候选", () => {
    const [candA, candB] = STAGE1_AB_BATCH.candidates;
    expect(candA).toBeDefined();
    expect(candB).toBeDefined();
    if (!candA || !candB) return;

    expect(isCandidateWinner(STAGE1_AB_BATCH, candA)).toBe(false);
    expect(isCandidateWinner(STAGE1_AB_BATCH, candB)).toBe(true);
    expect(isCandidateObjectivelyStabler(STAGE1_AB_BATCH, candA)).toBe(false);
    expect(isCandidateObjectivelyStabler(STAGE1_AB_BATCH, candB)).toBe(true);
    expect(resolvePrimaryCandidate(STAGE1_AB_BATCH)?.assetId).toBe("asset-b1");
    expect(resolveInitialFocusIndex(STAGE1_AB_BATCH)).toBe(1);
    expect(formatScoreMetric(0.94)).toBe("94");
    expect(formatScoreMetric(86)).toBe("86");
  });

  it("严格限制仅一阶段单品/搭配成图可设为试衣镜锚点，防止二阶段姿势或三阶段动图覆盖锚点", () => {
    expect(canPromoteToAnchor(STAGE1_AB_BATCH)).toBe(true);
    expect(
      canPromoteToAnchor({
        ...STAGE1_AB_BATCH,
        stage: "outfit",
      }),
    ).toBe(true);
    expect(canPromoteToAnchor(STAGE1_OUTFIT_RUNNING)).toBe(false);
    expect(canPromoteToAnchor({ ...STAGE1_AB_BATCH, status: "failed", candidates: [] })).toBe(
      false,
    );
    expect(canPromoteToAnchor(STAGE2_POSE_BATCH)).toBe(false);
    expect(canPromoteToAnchor(STAGE3_MOTION_BATCH)).toBe(false);
  });

  it("自动识别双图 A/B 并排模式与单幅/动图沉浸检视模式", () => {
    expect(resolveLightboxMode(STAGE1_AB_BATCH)).toBe("ab");
    expect(resolveLightboxMode(STAGE2_POSE_BATCH)).toBe("single");
    expect(resolveLightboxMode(STAGE3_MOTION_BATCH)).toBe("single");
  });
});

describe("StudioOutputsGallery & StudioABLightbox SSR rendering", () => {
  it("渲染双主题成片画廊并正确执行一阶段锚点按钮可见性隔离", () => {
    const stage1OnlyHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "zh-CN" },
        createElement(StudioOutputsGallery, {
          theme: "vell",
          batches: [STAGE1_AB_BATCH, STAGE1_OUTFIT_RUNNING],
          activeAnchorAssetId: "asset-a1",
          onOpenLightbox: () => {},
          onSetAnchor: () => {},
        }),
      ),
    );

    expect(stage1OnlyHtml).toContain("studio-gallery-root theme-vell");
    expect(stage1OnlyHtml).toContain("64%");
    expect(stage1OnlyHtml).toContain("客观更稳");
    expect(stage1OnlyHtml).toContain("已选定");
    expect(stage1OnlyHtml).toContain(">对比</button>");
    expect(stage1OnlyHtml).toContain('class="sg-btn anchor">设为锚点</button>');
    expect(stage1OnlyHtml).not.toContain("sg-subtitle");
    expect(stage1OnlyHtml).not.toContain("sg-skeleton-hint");

    const stage2And3Html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "zh-CN" },
        createElement(StudioOutputsGallery, {
          theme: "maison",
          batches: [STAGE2_POSE_BATCH, STAGE3_MOTION_BATCH],
          onOpenLightbox: () => {},
          onSetAnchor: () => {},
        }),
      ),
    );

    expect(stage2And3Html).toContain("studio-gallery-root theme-maison");
    expect(stage2And3Html).toContain(">查看</button>");
    expect(stage2And3Html).toContain("动图视频");
    expect(stage2And3Html).not.toContain('class="sg-btn anchor');
  });

  it("渲染 A/B 灯箱并排视图、客观评分摘要、6 项偏好原因与单幅动图播放", () => {
    const abHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "zh-CN" },
        createElement(StudioABLightbox, {
          theme: "vell",
          open: true,
          batch: STAGE1_AB_BATCH,
          onClose: () => {},
          onSelectWinner: () => {},
          onSetAnchor: () => {},
        }),
      ),
    );

    expect(abHtml).toContain("studio-lightbox-root theme-vell");
    expect(abHtml).toContain("sl-ab-grid");
    expect(abHtml).toContain("选定方案 A");
    expect(abHtml).toContain("已选定方案 B");
    expect(abHtml).toContain("综合稳定");
    expect(abHtml).toContain("人脸稳定");
    expect(abHtml).toContain("背景稳定");
    expect(abHtml).toContain("衣摆对齐");
    expect(abHtml).toContain('class="sl-anchor-btn">设为锚点</button>');
    expect(abHtml).toContain("ArcFace");
    expect(abHtml).toContain("0.894");
    expect(abHtml).not.toContain("sl-shortcuts");
    expect(PREFERENCE_REASON_CODES).toHaveLength(6);
    expect(abHtml).toContain("版型更合身");
    expect(abHtml).toContain("光影自然");

    // 无 objectiveScore 时不渲染评分条空洞
    const poseSingleHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "en-US" },
        createElement(StudioABLightbox, {
          theme: "maison",
          open: true,
          batch: STAGE2_POSE_BATCH,
          onClose: () => {},
          onSetAnchor: () => {},
        }),
      ),
    );
    expect(poseSingleHtml).toContain("studio-lightbox-root theme-maison");
    expect(poseSingleHtml).toContain("sl-single-wrap");
    expect(poseSingleHtml).not.toContain("sl-single-tag");
    expect(poseSingleHtml).not.toContain("sl-score-bar");
    expect(poseSingleHtml).not.toContain('class="sl-anchor-btn');

    // 三阶段动图渲染原生 video 循环播放
    const motionHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "zh-CN" },
        createElement(StudioABLightbox, {
          theme: "vell",
          open: true,
          batch: STAGE3_MOTION_BATCH,
          onClose: () => {},
        }),
      ),
    );
    expect(motionHtml).toContain("<video");
    expect(motionHtml).toMatch(/autoplay/i);
    expect(motionHtml).toContain("loop");
    expect(motionHtml).toMatch(/playsinline/i);
    expect(motionHtml).toContain("controls");
    expect(motionHtml).not.toContain("sl-video-hint");
  });
});
