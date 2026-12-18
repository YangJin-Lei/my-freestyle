import "./studio-b.css";
import {
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { assetUrl, type FitStyle } from "../../api";
import { CameraDistanceBar } from "../../components/CameraDistanceBar";
import { type I18nKey, useI18n } from "../../lib/i18n";
import { LocaleToggle } from "../../lib/i18n/LocaleToggle";
import { isLowResolutionDimensions } from "../../lib/image";
import { formatEstimateBadgeText } from "../../lib/preview";
import type { ProportionResult } from "../../lib/proportion";
import { usePhotoUrl } from "../../lib/useObjectUrl";
import { StudioOutputsModal } from "./gallery/StudioOutputsModal";
import { encodeOverlayDragPayload, OVERLAY_DRAG_MIME } from "./overlay/overlayCompositor";
import { StudioOverlayCanvas } from "./overlay/StudioOverlayCanvas";
import { StudioMotionPanel } from "./StudioMotionPanel";
import { POSE_PRESETS, type StudioTabId } from "./types";
import type { StudioController } from "./useStudioController";

function StudioBRailIcon({ kind }: { kind: "undo" | StudioTabId }) {
  switch (kind) {
    case "undo":
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M9 14 4 9l5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
        </svg>
      );
    case "calibration":
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="7.5" r="3.2" />
          <path d="M5.5 20a6.5 6.5 0 0 1 13 0" />
        </svg>
      );
    case "apparel":
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 4 5 5.5 3.5 9 6 10.5V20h12v-9.5L20.5 9 19 5.5 16 4c0 1.7-1.8 3-4 3S8 5.7 8 4Z" />
        </svg>
      );
    case "outfit":
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m12 3-8 4 8 4 8-4-8-4Z" />
          <path d="m4 12 8 4 8-4" />
          <path d="m4 17 8 4 8-4" />
        </svg>
      );
    case "poses":
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3a9 9 0 0 1 8.5 6" />
          <path d="M20.5 4v5h-5" />
          <path d="M12 21a9 9 0 0 1-8.5-6" />
          <path d="M3.5 20v-5h5" />
        </svg>
      );
    case "motion":
      return (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <polygon points="10 8.5 16 12 10 15.5" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

function formatConciseHemLine(
  t: (key: I18nKey, params?: Record<string, string | number | boolean | undefined>) => string,
  proportion?: ProportionResult,
): string {
  if (!proportion) {
    return t("studio.variantB.hemDefaultHint");
  }
  const hipSign = proportion.hemOffsetFromHipCm >= 0 ? "+" : "";
  const zoneLabel =
    proportion.hemZone === "cropped"
      ? t("studio.variantB.hemZoneCropped")
      : proportion.hemZone === "short"
        ? t("studio.variantB.hemZoneShort")
        : proportion.hemZone === "regular"
          ? t("studio.variantB.hemZoneRegular")
          : proportion.hemZone === "long_hip"
            ? t("studio.variantB.hemZoneLongHip")
            : t("studio.variantB.hemZoneLong");
  return t("studio.variantB.hemOffsetLine", {
    zone: zoneLabel,
    offset: `${hipSign}${proportion.hemOffsetFromHipCm.toFixed(1)}`,
  });
}

export interface StudioVariantBProps {
  readonly ctrl: StudioController;
  readonly onSwitchVariant: (variant: "a" | "b") => void;
}

const B_CATEGORY_TABS = [
  { id: "all", key: "studio.categories.bAll" },
  { id: "top", key: "studio.categories.bTop" },
  { id: "outerwear", key: "studio.categories.bOuterwear" },
  { id: "bottom", key: "studio.categories.bBottom" },
  { id: "shoes", key: "studio.categories.bShoes" },
  { id: "bag", key: "studio.categories.bBag" },
] as const satisfies readonly { readonly id: string; readonly key: I18nKey }[];

const B_STYLE_TILES = [
  { id: "all", key: "studio.categories.bFitAll" },
  { id: "slim", key: "studio.categories.bFitSlim" },
  { id: "regular", key: "studio.categories.bFitRegular" },
  { id: "oversized", key: "studio.categories.bFitOversized" },
] as const satisfies readonly { readonly id: string; readonly key: I18nKey }[];

const B_CAT_KEY_MAP: Readonly<Record<string, I18nKey>> = {
  all: "studio.categories.all",
  top: "studio.categories.top",
  outerwear: "studio.categories.outerwear",
  bottom: "studio.categories.bottom",
  dress: "studio.categories.dress",
  shoes: "studio.categories.shoes",
  bag: "studio.categories.bag",
  accessory: "studio.categories.accessory",
};

const B_POSE_KEYS = {
  three_quarter_turn: {
    label: "studio.poses.three_quarter_turn.label",
    desc: "studio.poses.three_quarter_turn.description",
  },
  hands_in_pockets: {
    label: "studio.poses.hands_in_pockets.label",
    desc: "studio.poses.hands_in_pockets.description",
  },
  walking_stride: {
    label: "studio.poses.walking_stride.label",
    desc: "studio.poses.walking_stride.description",
  },
  slight_lean: {
    label: "studio.poses.slight_lean.label",
    desc: "studio.poses.slight_lean.description",
  },
  back_three_quarter: {
    label: "studio.poses.back_three_quarter.label",
    desc: "studio.poses.back_three_quarter.description",
  },
} as const;

export function StudioVariantB({ ctrl, onSwitchVariant }: StudioVariantBProps) {
  const { locale, t } = useI18n();
  const [searchQuery, setSearchQuery] = useState("");
  const [fitTile, setFitTile] = useState("all");
  const [lookbookOpen, setLookbookOpen] = useState(false);
  const [lookbookIdx, setLookbookIdx] = useState(0);
  const [rotateDeg, setRotateDeg] = useState(0);
  const [editParamsOpen, setEditParamsOpen] = useState(false);
  const [dragOverUpload, setDragOverUpload] = useState(false);
  const dragStartRef = useRef<{ x: number; originDeg: number } | null>(null);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const garmentInputRef = useRef<HTMLInputElement>(null);
  const bFrameRef = useRef<HTMLDivElement>(null);
  const bStageImgRef = useRef<HTMLImageElement>(null);
  const localGarmentUrl = usePhotoUrl(ctrl.apparelForm.garmentPhotoId);
  const currentGarmentPreviewUrl =
    localGarmentUrl ??
    (ctrl.apparelForm.garmentAssetId ? assetUrl(ctrl.apparelForm.garmentAssetId) : undefined);

  const categoryText = (cat: string) => {
    const key = B_CAT_KEY_MAP[cat];
    return key ? t(key) : cat;
  };

  const filteredWardrobe = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ctrl.wardrobeItems.filter((item) => {
      if (ctrl.wardrobeCategory !== "all" && item.category !== ctrl.wardrobeCategory) {
        return false;
      }
      if (fitTile !== "all" && !item.tags.includes(fitTile)) {
        return false;
      }
      if (!q) return true;
      const catKey = B_CAT_KEY_MAP[item.category];
      return (
        item.title.toLowerCase().includes(q) ||
        (item.brand?.toLowerCase().includes(q) ?? false) ||
        (catKey ? t(catKey).toLowerCase().includes(q) : false)
      );
    });
  }, [ctrl.wardrobeItems, ctrl.wardrobeCategory, fitTile, searchQuery, t]);

  const selectedOutfitIds = new Set(ctrl.selectedOutfitItems.map((i) => i.id));
  const pendingLabel = ctrl.generatingStage1
    ? t("studio.stage.pendingStage1")
    : ctrl.derivingPose
      ? t("studio.stage.pendingStage2")
      : undefined;

  const isLowResSubject =
    ctrl.subjectDimensions !== undefined &&
    isLowResolutionDimensions(ctrl.subjectDimensions.width, ctrl.subjectDimensions.height);

  const lookbookEntries = useMemo(() => {
    const entries: Array<{
      id: string;
      title: string;
      url: string;
      meta: string;
      details: readonly string[];
    }> = [];
    if (ctrl.anchor) {
      entries.push({
        id: `anchor-${ctrl.anchor.assetId}`,
        title: ctrl.anchor.garmentSummary,
        url: ctrl.anchor.url,
        meta: "STAGE 1 ANCHOR",
        details: [
          ctrl.anchor.proportion?.hemPlacementDescription ?? t("studio.poses.lockedAnchorTitle"),
          `tier: ${ctrl.anchor.proportion?.hemZone ?? "calibrated"}`,
        ],
      });
    }
    for (const preset of POSE_PRESETS) {
      const derived = ctrl.derivedPoses[preset.id];
      if (derived) {
        entries.push({
          id: `pose-${preset.id}`,
          title: t(B_POSE_KEYS[preset.id].label),
          url: assetUrl(derived.assetId),
          meta: derived.preserveBackground ? "ORIGINAL BG" : "STUDIO GREY",
          details: [
            t(B_POSE_KEYS[preset.id].desc),
            derived.customPoseNote ?? t("studio.variantB.receiptSpecDefault"),
          ],
        });
      }
    }
    for (const saved of ctrl.looks) {
      entries.push({
        id: `look-${saved.id}`,
        title: saved.title,
        url: assetUrl(saved.anchorResultAssetId),
        meta: `${Object.keys(saved.derivedPoses).length} POSES`,
        details: saved.items.map((it) => `${it.title}${it.lengthCm ? ` · ${it.lengthCm}cm` : ""}`),
      });
    }
    return entries;
  }, [ctrl.anchor, ctrl.derivedPoses, ctrl.looks, t]);

  const handleStageDragDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = { x: event.clientX, originDeg: rotateDeg };
  };

  const handleStageDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dx = event.clientX - dragStartRef.current.x;
    const clamped = Math.max(-34, Math.min(34, dragStartRef.current.originDeg + dx * 0.22));
    setRotateDeg(clamped);
  };

  const handleStageDragUp = () => {
    dragStartRef.current = null;
    setRotateDeg(0);
  };

  const chestWarning = ctrl.proportion?.warnings.some((w) =>
    w.startsWith("garment_chest_smaller_than_body"),
  );
  const stage1CostLabel = formatEstimateBadgeText(ctrl.stage1Estimate, ctrl.previewStatus, locale);
  const poseCostLabel = formatEstimateBadgeText(ctrl.poseEstimate, ctrl.previewStatus, locale);

  return (
    <div className="studio-b-root">
      {/* Left Shop / Wardrobe Column */}
      <section className="studio-b-left">
        <div className="studio-b-header-row">
          <h1 className="studio-b-wordmark">{t("studio.brand.maisonTitle")}</h1>
          <div className="studio-b-nav-links">
            <LocaleToggle theme="maison" />
            <button
              type="button"
              className={ctrl.isOutputsOpen ? "studio-b-nav-pill active" : "studio-b-nav-pill"}
              onClick={ctrl.openOutputsGallery}
              title={t("studio.nav.galleryTitle")}
            >
              <span>{t("gallery.title")}</span>
              {ctrl.unreadOutputsCount > 0 && (
                <span className="studio-b-unread-badge">{ctrl.unreadOutputsCount}</span>
              )}
            </button>
            <button
              type="button"
              className="studio-b-nav-pill"
              onClick={() => onSwitchVariant("a")}
              title={t("studio.nav.switchToVellTitle")}
            >
              {t("studio.nav.switchToVell")}
            </button>
            <a className="studio-b-nav-pill" href="#/apparel">
              {t("studio.nav.classicShort")}
            </a>
          </div>
        </div>

        <div className="studio-b-panel studio-b-shop">
          <div className="studio-b-search-wrap">
            <span aria-hidden="true">⌕</span>
            <input
              className="studio-b-search-input"
              value={searchQuery}
              placeholder={t("studio.variantB.searchPlaceholder")}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>

          <div className="studio-b-cat-tabs">
            {B_CATEGORY_TABS.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={
                  ctrl.wardrobeCategory === cat.id ? "studio-b-cat-btn active" : "studio-b-cat-btn"
                }
                onClick={() => ctrl.setWardrobeCategory(cat.id)}
              >
                {t(cat.key)}
              </button>
            ))}
          </div>

          <div className="studio-b-shop-scroll">
            <div className="studio-b-section-head">
              <span>{t("studio.variantB.fitFilterTitle")}</span>
              <button
                type="button"
                className="studio-b-nav-pill"
                onClick={() => {
                  setFitTile("all");
                  ctrl.setWardrobeCategory("all");
                }}
              >
                {t("studio.variantB.resetAll")}
              </button>
            </div>

            <div className="studio-b-tiles">
              {B_STYLE_TILES.map((tile) => (
                <button
                  key={tile.id}
                  type="button"
                  className={fitTile === tile.id ? "studio-b-tile active" : "studio-b-tile"}
                  onClick={() => setFitTile(tile.id)}
                >
                  {t(tile.key)}
                </button>
              ))}
            </div>

            <div className="studio-b-section-head">
              <span>
                {t("studio.variantB.wardrobeShotsTitle", { count: filteredWardrobe.length })}
              </span>
              <button
                type="button"
                className="studio-b-nav-pill"
                onClick={() => garmentInputRef.current?.click()}
              >
                {t("studio.variantB.uploadPieceBtn")}
              </button>
            </div>

            {filteredWardrobe.length === 0 ? (
              <button
                type="button"
                className={dragOverUpload ? "studio-b-empty-drop dragging" : "studio-b-empty-drop"}
                onClick={() => garmentInputRef.current?.click()}
                onDragOver={(event: ReactDragEvent<HTMLButtonElement>) => {
                  event.preventDefault();
                  setDragOverUpload(true);
                }}
                onDragLeave={() => setDragOverUpload(false)}
                onDrop={(event: ReactDragEvent<HTMLButtonElement>) => {
                  event.preventDefault();
                  setDragOverUpload(false);
                  const file = event.dataTransfer.files?.[0];
                  if (file) void ctrl.handleUploadGarmentFile(file);
                }}
              >
                <strong>
                  {ctrl.wardrobeItems.length === 0
                    ? t("studio.variantB.emptyUploadTitle")
                    : t("studio.variantB.emptyFilterTitle")}
                </strong>
                <span>
                  {ctrl.wardrobeItems.length === 0
                    ? t("studio.variantB.emptyUploadHint")
                    : t("studio.variantB.emptyFilterHint")}
                </span>
              </button>
            ) : (
              <div className="studio-b-prod-grid">
                {filteredWardrobe.map((item) => {
                  const isWearing =
                    ctrl.activeTab === "outfit"
                      ? selectedOutfitIds.has(item.id)
                      : ctrl.apparelForm.selectedWardrobeItemId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={isWearing ? "studio-b-prod-card wearing" : "studio-b-prod-card"}
                    >
                      <button
                        type="button"
                        className="studio-b-prod-main"
                        draggable={Boolean(item.assetId)}
                        onDragStart={(event) => {
                          if (!item.assetId) return;
                          event.dataTransfer.setData(
                            OVERLAY_DRAG_MIME,
                            encodeOverlayDragPayload({
                              itemId: item.id,
                              name: item.title,
                              category: item.category,
                              rawSrc: assetUrl(item.assetId),
                              brand: item.brand,
                              selectedSize: item.measurements.sizeLabel,
                              garmentLengthCm: item.measurements.lengthCm,
                              garmentShoulderCm: item.measurements.shoulderWidthCm,
                              garmentChestCm: item.measurements.chestCm,
                              sleeveLengthCm: item.measurements.sleeveLengthCm,
                            }),
                          );
                          event.dataTransfer.effectAllowed = "copy";
                        }}
                        onClick={() => {
                          if (ctrl.activeTab === "outfit") {
                            ctrl.toggleOutfitItem(item);
                          } else {
                            ctrl.setApparelForm((prev) => ({
                              ...prev,
                              selectedWardrobeItemId: item.id,
                              garmentPhotoId: undefined,
                              garmentAssetId: item.assetId,
                              garmentRefRole: "garment",
                              title: item.title,
                              brand: item.brand ?? "",
                              selectedSize: item.measurements.sizeLabel ?? prev.selectedSize,
                              garmentLengthCm: item.measurements.lengthCm ?? prev.garmentLengthCm,
                              garmentShoulderCm:
                                item.measurements.shoulderWidthCm ?? prev.garmentShoulderCm,
                              garmentChestCm: item.measurements.chestCm ?? prev.garmentChestCm,
                              sleeveLengthCm:
                                item.measurements.sleeveLengthCm ?? prev.sleeveLengthCm,
                            }));
                          }
                        }}
                      >
                        <div className="studio-b-prod-media">
                          {item.assetId ? (
                            <img src={assetUrl(item.assetId)} alt={item.title} />
                          ) : (
                            <span>{t("common.noImage")}</span>
                          )}
                          {isWearing && (
                            <span className="studio-b-wearing-tag">
                              {t("studio.variantB.wearingTag")}
                            </span>
                          )}
                        </div>
                        <span className="studio-b-prod-title">{item.title}</span>
                        <span className="studio-b-prod-meta">
                          {categoryText(item.category)}
                          {item.measurements.lengthCm ? ` · ${item.measurements.lengthCm}cm` : ""}
                        </span>
                      </button>
                      {item.assetId && (
                        <button
                          type="button"
                          className="studio-b-try-chip"
                          onClick={(event) => {
                            event.stopPropagation();
                            ctrl.handleApplyWardrobeItemToOverlay(item);
                          }}
                        >
                          {t("studio.overlay.applyNow")}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <nav className="studio-b-bottom-tabs" aria-label={t("studio.nav.tabsAriaLabel")}>
            {(
              [
                ["calibration", "studio.nav.shortCalibration"],
                ["apparel", "studio.nav.shortApparel"],
                ["outfit", "studio.nav.shortOutfit"],
                ["poses", "studio.nav.shortPoses"],
                ["motion", "studio.nav.shortMotion"],
              ] as const
            ).map(([id, key]) => (
              <button
                key={id}
                type="button"
                className={ctrl.activeTab === id ? "studio-b-btab active" : "studio-b-btab"}
                onClick={() => ctrl.setActiveTab(id as StudioTabId)}
              >
                {t(key)}
              </button>
            ))}
          </nav>
        </div>
      </section>

      {/* Center Stage: Huge Model on White 360° Turntable Platform */}
      <section className="studio-b-center" aria-label={t("studio.variantB.stageAriaLabel")}>
        {ctrl.toast && (
          <div className={ctrl.toast.isError ? "studio-toast error" : "studio-toast"} role="status">
            <span>{ctrl.toast.text}</span>
            {ctrl.toast.actionLabel && ctrl.toast.onAction && (
              <button type="button" className="studio-toast-action" onClick={ctrl.toast.onAction}>
                {ctrl.toast.actionLabel}
              </button>
            )}
          </div>
        )}

        <div className="studio-b-mode-pill">
          <button
            type="button"
            className={
              ctrl.stageView === "subject" ? "studio-b-mode-btn active" : "studio-b-mode-btn"
            }
            onClick={() => ctrl.switchStageView("subject")}
          >
            {t("studio.variantB.modeSubject")}
          </button>
          <button
            type="button"
            className={
              ctrl.stageView === "anchor" ? "studio-b-mode-btn active" : "studio-b-mode-btn"
            }
            disabled={!ctrl.anchor}
            onClick={() => ctrl.switchStageView("anchor")}
          >
            {t("studio.variantB.modeAnchor")}
          </button>
          <button
            type="button"
            className={
              ctrl.stageView !== "subject" && ctrl.stageView !== "anchor"
                ? "studio-b-mode-btn active"
                : "studio-b-mode-btn"
            }
            onClick={() => ctrl.setActiveTab("poses")}
          >
            {t("studio.variantB.modePoses")}
          </button>
          <button
            type="button"
            className={lookbookOpen ? "studio-b-mode-btn active" : "studio-b-mode-btn"}
            onClick={() => setLookbookOpen(true)}
          >
            {t("studio.variantB.modeLookbook")}
          </button>
          <button
            type="button"
            className={
              ctrl.overlayVisible && ctrl.overlayLayers.some((layer) => layer.visible)
                ? "studio-b-mode-btn active"
                : "studio-b-mode-btn"
            }
            onClick={() => ctrl.setOverlayVisible((v) => !v)}
          >
            {ctrl.overlayLayers.length > 0
              ? `${t("studio.overlay.toggleDock")} (${ctrl.overlayLayers.length})`
              : t("studio.overlay.toggleDock")}
          </button>
        </div>

        <div className="studio-b-stage-wrap">
          <div className="studio-b-rail">
            <button
              type="button"
              className="studio-b-rail-btn"
              disabled={!ctrl.history.canUndo}
              title={t("studio.dock.undoTitle")}
              aria-label={t("studio.variantB.railUndo")}
              onClick={ctrl.handleUndo}
            >
              <StudioBRailIcon kind="undo" />
            </button>
            <button
              type="button"
              className={
                ctrl.activeTab === "calibration" ? "studio-b-rail-btn active" : "studio-b-rail-btn"
              }
              title={t("studio.variantB.railCalibration")}
              aria-label={t("studio.variantB.railCalibration")}
              onClick={() => ctrl.setActiveTab("calibration")}
            >
              <StudioBRailIcon kind="calibration" />
            </button>
            <button
              type="button"
              className={
                ctrl.activeTab === "apparel" ? "studio-b-rail-btn active" : "studio-b-rail-btn"
              }
              title={t("studio.variantB.railApparel")}
              aria-label={t("studio.variantB.railApparel")}
              onClick={() => ctrl.setActiveTab("apparel")}
            >
              <StudioBRailIcon kind="apparel" />
            </button>
            <button
              type="button"
              className={
                ctrl.activeTab === "outfit" ? "studio-b-rail-btn active" : "studio-b-rail-btn"
              }
              title={t("studio.variantB.railOutfit")}
              aria-label={t("studio.variantB.railOutfit")}
              onClick={() => ctrl.setActiveTab("outfit")}
            >
              <StudioBRailIcon kind="outfit" />
            </button>
            <button
              type="button"
              className={
                ctrl.activeTab === "poses" ? "studio-b-rail-btn active" : "studio-b-rail-btn"
              }
              title={t("studio.variantB.railPoses")}
              aria-label={t("studio.variantB.railPoses")}
              onClick={() => ctrl.setActiveTab("poses")}
            >
              <StudioBRailIcon kind="poses" />
            </button>
            <button
              type="button"
              className={
                ctrl.activeTab === "motion" ? "studio-b-rail-btn active" : "studio-b-rail-btn"
              }
              title={t("studio.variantB.railMotion")}
              aria-label={t("studio.variantB.railMotion")}
              onClick={() => ctrl.setActiveTab("motion")}
            >
              <StudioBRailIcon kind="motion" />
            </button>
          </div>

          <div
            className="studio-b-figure-area"
            onPointerDown={handleStageDragDown}
            onPointerMove={handleStageDragMove}
            onPointerUp={handleStageDragUp}
            onPointerCancel={handleStageDragUp}
          >
            <div
              className="studio-b-figure-spin"
              style={{ transform: rotateDeg ? `rotateY(${rotateDeg}deg)` : undefined }}
            >
              {ctrl.currentViewUrl ? (
                ctrl.isVideoView ? (
                  <video
                    className="studio-b-model-img"
                    src={ctrl.currentViewUrl}
                    autoPlay
                    loop
                    muted
                    playsInline
                    controls
                  />
                ) : (
                  <div className="studio-b-stage-frame" ref={bFrameRef}>
                    <img
                      ref={bStageImgRef}
                      className={
                        ctrl.shouldMultiplyBlend
                          ? "studio-b-model-img soft-multiply"
                          : "studio-b-model-img"
                      }
                      src={ctrl.currentViewUrl}
                      alt={t("studio.stage.mainStageAlt")}
                      draggable={false}
                    />
                    <StudioOverlayCanvas
                      theme="maison"
                      containerRef={bFrameRef}
                      imgRef={bStageImgRef}
                      enabled={
                        ctrl.overlayVisible &&
                        ctrl.stageView === "subject" &&
                        !ctrl.isVideoView &&
                        !ctrl.compareOriginal
                      }
                      dropEnabled={!ctrl.isVideoView && !ctrl.compareOriginal}
                      pointerLocked={ctrl.calibrationOpen}
                      layers={ctrl.overlayLayers}
                      selectedLayerId={ctrl.activeOverlayLayerId}
                      proportion={ctrl.proportion}
                      subjectDimensions={ctrl.subjectDimensions}
                      onSelectLayer={ctrl.setActiveOverlayLayerId}
                      onUpdateLayer={ctrl.updateOverlayLayer}
                      onResetLayer={ctrl.resetOverlayLayer}
                      onBringForward={ctrl.bringOverlayForward}
                      onSendBackward={ctrl.sendOverlayBackward}
                      onRemoveLayer={ctrl.removeOverlayLayer}
                      onDropPayload={ctrl.handleApplyPayloadToOverlay}
                      onDropFile={(file) => void ctrl.handleDropFileOnStage(file)}
                    />
                  </div>
                )
              ) : (
                <button
                  type="button"
                  className="studio-b-cta secondary"
                  style={{ width: 220, marginBottom: 48 }}
                  onClick={() => subjectInputRef.current?.click()}
                >
                  {t("studio.stage.emptyUploadTitle")}
                </button>
              )}
              {pendingLabel && <div className="studio-phase-banner">{pendingLabel}</div>}
            </div>
          </div>

          <div className="studio-b-worn-strip">
            {ctrl.subjectUrl && (
              <button
                type="button"
                className={
                  ctrl.stageView === "subject"
                    ? "studio-b-strip-thumb active"
                    : "studio-b-strip-thumb"
                }
                title={t("studio.leftRail.viewSubject")}
                onClick={() => ctrl.switchStageView("subject")}
              >
                <img src={ctrl.subjectUrl} alt={t("studio.leftRail.viewSubject")} />
              </button>
            )}
            {ctrl.anchor && (
              <button
                type="button"
                className={
                  ctrl.stageView === "anchor"
                    ? "studio-b-strip-thumb active"
                    : "studio-b-strip-thumb"
                }
                title={t("studio.leftRail.viewAnchor")}
                onClick={() => ctrl.switchStageView("anchor")}
              >
                <img src={ctrl.anchor.url} alt={t("studio.leftRail.viewAnchor")} />
              </button>
            )}
            {POSE_PRESETS.filter((p) => Boolean(ctrl.derivedPoses[p.id])).map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={
                  ctrl.stageView === preset.id
                    ? "studio-b-strip-thumb active"
                    : "studio-b-strip-thumb"
                }
                title={t(B_POSE_KEYS[preset.id].label)}
                onClick={() => ctrl.switchStageView(preset.id)}
              >
                <img
                  src={assetUrl(ctrl.derivedPoses[preset.id]?.assetId as string)}
                  alt={t(B_POSE_KEYS[preset.id].label)}
                />
              </button>
            ))}
          </div>

          {isLowResSubject && ctrl.subjectDimensions && (
            <div className="studio-b-lowres-chip" title={t("studio.stage.lowResTooltip")}>
              {t("studio.stage.lowResChip", {
                width: ctrl.subjectDimensions.width,
                height: ctrl.subjectDimensions.height,
              })}
            </div>
          )}
        </div>
      </section>

      {/* Right Column: YOUR LOOK / STYLE & FIT / SAVED LOOKS */}
      <section className="studio-b-right">
        <div className="studio-b-panel studio-b-look-card">
          <div className="studio-b-look-head">
            <h2 className="studio-b-look-title">{t("studio.variantB.lookTitle")}</h2>
            <span>{ctrl.proportion?.hemZone ?? t("studio.variantB.physicsReady")}</span>
          </div>

          <div className="studio-b-look-body" key={ctrl.activeTab}>
            {ctrl.activeTab === "calibration" && (
              <div className="studio-section">
                <div className="studio-btn-row">
                  <button
                    type="button"
                    className="studio-b-nav-pill"
                    onClick={() => subjectInputRef.current?.click()}
                  >
                    {t("studio.variantB.uploadSubjectBtn")}
                  </button>
                  <button
                    type="button"
                    className="studio-b-nav-pill"
                    onClick={() => ctrl.setBlendWhiteBackdrop(!ctrl.blendWhiteBackdrop)}
                  >
                    {ctrl.blendWhiteBackdrop
                      ? t("studio.variantB.smartWhiteOn")
                      : t("studio.variantB.smartWhiteOff")}
                  </button>
                </div>
                <CameraDistanceBar
                  theme="light"
                  hasPhoto={Boolean(ctrl.subjectPhotoId)}
                  value={ctrl.cameraMeta}
                  onChange={ctrl.setCameraMeta}
                  derivedDistanceM={
                    ctrl.proportion?.cameraPerspective?.estimatedDistanceCm
                      ? ctrl.proportion.cameraPerspective.estimatedDistanceCm / 100
                      : undefined
                  }
                />
              </div>
            )}

            {(ctrl.activeTab === "apparel" || ctrl.activeTab === "outfit") && (
              <>
                {ctrl.activeTab === "apparel" && ctrl.preferenceSummaryLine && (
                  <div className="studio-b-pref-hint" role="status">
                    <span className="studio-pref-dot" aria-hidden="true" />
                    <span>{ctrl.preferenceSummaryLine}</span>
                  </div>
                )}

                <div className="studio-b-look-items">
                  {ctrl.activeTab === "outfit" ? (
                    ctrl.selectedOutfitItems.length > 0 ? (
                      ctrl.selectedOutfitItems.map((item) => (
                        <div key={item.id} className="studio-b-look-item">
                          <div className="studio-b-look-thumb">
                            {item.assetId ? (
                              <img src={assetUrl(item.assetId)} alt={item.title} />
                            ) : (
                              <span>{t("studio.variantB.noImage")}</span>
                            )}
                          </div>
                          <div className="studio-b-look-copy">
                            <div className="studio-b-look-name">{item.title}</div>
                            <div className="studio-b-look-spec">
                              {categoryText(item.category)}
                              {item.measurements.sizeLabel
                                ? ` · ${item.measurements.sizeLabel}`
                                : ""}
                              {item.measurements.lengthCm
                                ? ` · ${item.measurements.lengthCm}cm`
                                : ""}
                            </div>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="studio-b-look-spec">
                        {t("studio.variantB.emptyOutfitHint")}
                      </div>
                    )
                  ) : (
                    <div className="studio-b-look-item">
                      {currentGarmentPreviewUrl ? (
                        <button
                          type="button"
                          className="studio-b-look-thumb"
                          style={{ padding: 0, cursor: "grab" }}
                          draggable
                          onDragStart={(event) => {
                            event.dataTransfer.setData(
                              OVERLAY_DRAG_MIME,
                              encodeOverlayDragPayload({
                                itemId: ctrl.apparelForm.selectedWardrobeItemId,
                                name: ctrl.apparelForm.title || t("studio.variantB.unnamedUpper"),
                                category: "top",
                                rawSrc: currentGarmentPreviewUrl,
                                brand: ctrl.apparelForm.brand,
                                selectedSize: ctrl.apparelForm.selectedSize,
                                garmentLengthCm: ctrl.apparelForm.garmentLengthCm,
                                garmentShoulderCm: ctrl.apparelForm.garmentShoulderCm,
                                garmentChestCm: ctrl.apparelForm.garmentChestCm,
                                sleeveLengthCm: ctrl.apparelForm.sleeveLengthCm,
                              }),
                            );
                            event.dataTransfer.effectAllowed = "copy";
                          }}
                          onClick={() =>
                            ctrl.handleApplyPayloadToOverlay({
                              itemId: ctrl.apparelForm.selectedWardrobeItemId,
                              name: ctrl.apparelForm.title || t("studio.variantB.unnamedUpper"),
                              category: "top",
                              rawSrc: currentGarmentPreviewUrl,
                              brand: ctrl.apparelForm.brand,
                              selectedSize: ctrl.apparelForm.selectedSize,
                              garmentLengthCm: ctrl.apparelForm.garmentLengthCm,
                              garmentShoulderCm: ctrl.apparelForm.garmentShoulderCm,
                              garmentChestCm: ctrl.apparelForm.garmentChestCm,
                              sleeveLengthCm: ctrl.apparelForm.sleeveLengthCm,
                            })
                          }
                        >
                          <img
                            src={currentGarmentPreviewUrl}
                            alt={t("studio.apparel.selectedGarmentAlt")}
                          />
                        </button>
                      ) : (
                        <div className="studio-b-look-thumb">
                          <span>{t("studio.variantB.unselected")}</span>
                        </div>
                      )}
                      <div className="studio-b-look-copy">
                        <div className="studio-b-look-name">
                          {ctrl.apparelForm.title || t("studio.variantB.unnamedUpper")}
                        </div>
                        <div className="studio-b-look-spec">
                          {ctrl.apparelForm.selectedSize
                            ? `${ctrl.apparelForm.selectedSize} · `
                            : ""}
                          {t("studio.apparel.fieldLength")} {ctrl.apparelForm.garmentLengthCm}cm ·{" "}
                          {t("studio.apparel.fieldChest")} {ctrl.apparelForm.garmentChestCm}cm ·{" "}
                          {t("studio.apparel.fieldShoulder")} {ctrl.apparelForm.garmentShoulderCm}cm
                        </div>
                      </div>
                      {currentGarmentPreviewUrl && (
                        <button
                          type="button"
                          className="studio-b-nav-pill"
                          onClick={() =>
                            ctrl.handleApplyPayloadToOverlay({
                              itemId: ctrl.apparelForm.selectedWardrobeItemId,
                              name: ctrl.apparelForm.title || t("studio.variantB.unnamedUpper"),
                              category: "top",
                              rawSrc: currentGarmentPreviewUrl,
                              brand: ctrl.apparelForm.brand,
                              selectedSize: ctrl.apparelForm.selectedSize,
                              garmentLengthCm: ctrl.apparelForm.garmentLengthCm,
                              garmentShoulderCm: ctrl.apparelForm.garmentShoulderCm,
                              garmentChestCm: ctrl.apparelForm.garmentChestCm,
                              sleeveLengthCm: ctrl.apparelForm.sleeveLengthCm,
                            })
                          }
                        >
                          {t("studio.overlay.applyNow")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="studio-b-nav-pill"
                        onClick={() => garmentInputRef.current?.click()}
                      >
                        {t("studio.variantB.changeImg")}
                      </button>
                    </div>
                  )}
                </div>

                <div className="studio-b-section-head">
                  <span>{t("studio.variantB.specsTitle")}</span>
                  <button
                    type="button"
                    className="studio-b-nav-pill"
                    aria-expanded={editParamsOpen}
                    onClick={() => setEditParamsOpen((open) => !open)}
                  >
                    {editParamsOpen
                      ? t("studio.variantB.collapseParams")
                      : t("studio.variantB.expandParams")}
                  </button>
                </div>

                {editParamsOpen && (
                  <div className="studio-b-param-drawer">
                    <div className="studio-field-grid">
                      <label className="studio-field full">
                        <span style={{ color: "var(--sb-ink-2)" }}>
                          {t("studio.apparel.fieldTitle")}
                        </span>
                        <input
                          className="studio-b-input"
                          value={ctrl.apparelForm.title}
                          placeholder={t("studio.apparel.fieldTitlePlaceholder")}
                          onChange={(event) =>
                            ctrl.setApparelForm((prev) => ({ ...prev, title: event.target.value }))
                          }
                        />
                      </label>
                      <label className="studio-field">
                        <span style={{ color: "var(--sb-ink-2)" }}>
                          {t("studio.apparel.fieldLength")}
                        </span>
                        <input
                          className="studio-b-input"
                          type="number"
                          value={ctrl.apparelForm.garmentLengthCm}
                          onChange={(event) => {
                            const v = Number(event.target.value);
                            if (Number.isFinite(v) && v > 0) {
                              ctrl.setApparelForm((prev) => ({ ...prev, garmentLengthCm: v }));
                            }
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span style={{ color: "var(--sb-ink-2)" }}>
                          {t("studio.apparel.fieldChest")}
                        </span>
                        <input
                          className="studio-b-input"
                          type="number"
                          value={ctrl.apparelForm.garmentChestCm}
                          onChange={(event) => {
                            const v = Number(event.target.value);
                            if (Number.isFinite(v) && v > 0) {
                              ctrl.setApparelForm((prev) => ({ ...prev, garmentChestCm: v }));
                            }
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span style={{ color: "var(--sb-ink-2)" }}>
                          {t("studio.apparel.fieldShoulder")}
                        </span>
                        <input
                          className="studio-b-input"
                          type="number"
                          value={ctrl.apparelForm.garmentShoulderCm}
                          onChange={(event) => {
                            const v = Number(event.target.value);
                            if (Number.isFinite(v) && v > 0) {
                              ctrl.setApparelForm((prev) => ({ ...prev, garmentShoulderCm: v }));
                            }
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span style={{ color: "var(--sb-ink-2)" }}>
                          {t("studio.apparel.fieldFit")}
                        </span>
                        <select
                          className="studio-b-select"
                          value={ctrl.apparelForm.fitStyle}
                          onChange={(event) =>
                            ctrl.setApparelForm((prev) => ({
                              ...prev,
                              fitStyle: event.target.value as "" | FitStyle,
                            }))
                          }
                        >
                          <option value="">{t("studio.apparel.fitDefault")}</option>
                          <option value="slim">{t("studio.apparel.fitSlim")}</option>
                          <option value="regular">{t("studio.apparel.fitRegular")}</option>
                          <option value="oversized">{t("studio.apparel.fitOversized")}</option>
                        </select>
                      </label>
                    </div>
                  </div>
                )}

                <div>
                  <div className="studio-b-section-head" style={{ marginBottom: 4 }}>
                    <span>{t("studio.variantB.styleFitTitle")}</span>
                  </div>
                  <div className="studio-b-fit-row">
                    <span className={chestWarning ? "studio-b-check warn" : "studio-b-check"}>
                      {chestWarning ? "!" : "✓"}
                    </span>
                    <span className="studio-b-fit-text">
                      {chestWarning ? t("studio.variantB.chestWarn") : t("studio.variantB.chestOk")}
                    </span>
                  </div>
                  <div
                    className="studio-b-fit-row"
                    title={
                      ctrl.proportion?.hemPlacementDescription ??
                      t("studio.variantB.hemDefaultHint")
                    }
                  >
                    <span className="studio-b-check">✓</span>
                    <span className="studio-b-fit-text">
                      {formatConciseHemLine(t, ctrl.proportion)}
                    </span>
                  </div>
                  <div className="studio-b-fit-row">
                    <span className="studio-b-check">✓</span>
                    <span className="studio-b-fit-text">{t("studio.variantB.lowerAndFaceOk")}</span>
                  </div>
                </div>

                {ctrl.activeTab === "apparel" && ctrl.stage1CandidateCount === 2 && (
                  <>
                    <div className="studio-ab-row">
                      <span className="studio-b-fit-text" style={{ color: "var(--sb-ink-2)" }}>
                        {t("studio.ab.strategyLabel")}
                      </span>
                      <div className="studio-ab-seg">
                        <button
                          type="button"
                          className={
                            ctrl.stage1ABMode === "same_spec"
                              ? "studio-ab-btn active"
                              : "studio-ab-btn"
                          }
                          onClick={() => ctrl.setStage1ABMode("same_spec")}
                        >
                          {t("studio.ab.sameSpec")}
                        </button>
                        <button
                          type="button"
                          className={
                            ctrl.stage1ABMode === "compare_spec"
                              ? "studio-ab-btn active"
                              : "studio-ab-btn"
                          }
                          onClick={() => ctrl.setStage1ABMode("compare_spec")}
                        >
                          {t("studio.ab.compareSpec")}
                        </button>
                      </div>
                    </div>

                    {ctrl.stage1ABMode === "compare_spec" && (
                      <div className="studio-ab-compare-grid">
                        <label className="studio-field">
                          <span style={{ color: "var(--sb-ink-2)" }}>
                            {t("studio.ab.optionBSizeShort")}
                          </span>
                          <input
                            className="studio-b-input"
                            value={ctrl.compareGarmentForm.selectedSize}
                            placeholder="L / XL"
                            onChange={(event) =>
                              ctrl.setCompareGarmentForm((prev) => ({
                                ...prev,
                                selectedSize: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <label className="studio-field">
                          <span style={{ color: "var(--sb-ink-2)" }}>
                            {t("studio.apparel.fieldLength")}
                          </span>
                          <input
                            className="studio-b-input"
                            type="number"
                            min={20}
                            max={160}
                            value={ctrl.compareGarmentForm.garmentLengthCm}
                            onChange={(event) => {
                              const v = Number(event.target.value);
                              if (Number.isFinite(v) && v > 0) {
                                ctrl.setCompareGarmentForm((prev) => ({
                                  ...prev,
                                  garmentLengthCm: v,
                                }));
                              }
                            }}
                          />
                        </label>
                        <label className="studio-field">
                          <span style={{ color: "var(--sb-ink-2)" }}>
                            {t("studio.apparel.fieldChest")}
                          </span>
                          <input
                            className="studio-b-input"
                            type="number"
                            min={50}
                            max={180}
                            value={ctrl.compareGarmentForm.garmentChestCm}
                            onChange={(event) => {
                              const v = Number(event.target.value);
                              if (Number.isFinite(v) && v > 0) {
                                ctrl.setCompareGarmentForm((prev) => ({
                                  ...prev,
                                  garmentChestCm: v,
                                }));
                              }
                            }}
                          />
                        </label>
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {ctrl.activeTab === "poses" && (
              <>
                <div className="studio-b-section-head">
                  <span>{t("studio.poses.sceneLabel")}</span>
                </div>
                <div className="studio-chips">
                  {ctrl.scenePresets.map((scene) => (
                    <button
                      key={scene.id}
                      type="button"
                      className={
                        ctrl.selectedScenePresetId === scene.id
                          ? "studio-b-tile active"
                          : "studio-b-tile"
                      }
                      style={{ height: 30, padding: "0 10px" }}
                      onClick={() => ctrl.setSelectedScenePresetId(scene.id)}
                    >
                      {scene.id === "keep_original"
                        ? t("studio.poses.scenePreserveOriginal")
                        : scene.id === "minimal_studio"
                          ? t("studio.poses.sceneMinimalGrey")
                          : scene.name}
                    </button>
                  ))}
                </div>
                <div className="studio-pose-grid">
                  {POSE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={
                        ctrl.activePosePreset === preset.id
                          ? "studio-pose-card active"
                          : "studio-pose-card"
                      }
                      onClick={() => ctrl.setActivePosePreset(preset.id)}
                    >
                      <div>
                        <span className="studio-pose-card-title">
                          {t(B_POSE_KEYS[preset.id].label)}
                        </span>
                        <span className="studio-pose-card-desc">
                          {t(B_POSE_KEYS[preset.id].desc)}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
                <div className="studio-ab-row">
                  <span className="studio-b-fit-text" style={{ color: "var(--sb-ink-2)" }}>
                    {t("studio.ab.poseCountLabel")}
                  </span>
                  <div className="studio-ab-seg">
                    <button
                      type="button"
                      className={
                        ctrl.poseCandidateCount === 1 ? "studio-ab-btn active" : "studio-ab-btn"
                      }
                      onClick={() => ctrl.setPoseCandidateCount(1)}
                    >
                      {t("studio.ab.single1x")}
                    </button>
                    <button
                      type="button"
                      className={
                        ctrl.poseCandidateCount === 2 ? "studio-ab-btn active" : "studio-ab-btn"
                      }
                      onClick={() => ctrl.setPoseCandidateCount(2)}
                    >
                      {t("studio.ab.compare2x")}
                    </button>
                  </div>
                </div>

                <div className="studio-estimate-bar">
                  <span>
                    {poseCostLabel}
                    {ctrl.poseCandidateCount === 2 ? " · 2x A/B" : ""}
                  </span>
                </div>
                <button
                  type="button"
                  className="studio-b-cta"
                  disabled={!ctrl.anchor || ctrl.derivingPose}
                  onClick={() => void ctrl.handleDerivePose()}
                >
                  {ctrl.derivingPose
                    ? t("studio.variantB.derivingPoseBtn")
                    : t("studio.variantB.derivePoseBtn")}
                </button>
              </>
            )}

            {ctrl.activeTab === "motion" && (
              <StudioMotionPanel
                anchor={ctrl.anchor}
                derivedPoses={ctrl.derivedPoses}
                motionMode={ctrl.motionMode}
                onChangeMotionMode={ctrl.setMotionMode}
                motionPreset={ctrl.motionPreset}
                onChangeMotionPreset={ctrl.setMotionPreset}
                motionDurationSec={ctrl.motionDurationSec}
                onChangeDurationSec={ctrl.setMotionDurationSec}
                motionStartAssetId={ctrl.motionStartAssetId}
                onChangeStartAssetId={ctrl.setMotionStartAssetId}
                motionEndAssetId={ctrl.motionEndAssetId}
                onChangeEndAssetId={ctrl.setMotionEndAssetId}
                customMotionNote={ctrl.customMotionNote}
                onChangeCustomMotionNote={ctrl.setCustomMotionNote}
                forceRefresh={ctrl.forceRefresh}
                onToggleForceRefresh={ctrl.setForceRefresh}
                motionEstimate={ctrl.motionEstimate}
                motionResult={ctrl.motionResult}
                estimatingMotion={ctrl.estimatingMotion}
                creatingMotion={ctrl.creatingMotion}
                onEstimateMotion={() => void ctrl.handleEstimateMotion()}
                onCreateMotion={() => void ctrl.handleCreateMotion()}
                onViewMotionInStage={() => ctrl.switchStageView("motion")}
              />
            )}

            {ctrl.anchor && (
              <button
                type="button"
                className="studio-b-cta secondary"
                disabled={ctrl.savingLook}
                onClick={() => void ctrl.handleSaveLook()}
              >
                {ctrl.savingLook ? t("common.saving") : t("studio.variantB.saveLookBtn")}
              </button>
            )}
          </div>
          {(ctrl.activeTab === "apparel" || ctrl.activeTab === "outfit") && (
            <footer className="studio-b-look-footer">
              <div className="studio-ab-row">
                <span className="studio-b-fit-text" style={{ color: "var(--sb-ink-2)" }}>
                  {t("studio.ab.modeLabel")}
                </span>
                <div className="studio-ab-seg">
                  <button
                    type="button"
                    className={
                      ctrl.stage1CandidateCount === 1 ? "studio-ab-btn active" : "studio-ab-btn"
                    }
                    onClick={() => ctrl.setStage1CandidateCount(1)}
                  >
                    {t("studio.ab.single1x")}
                  </button>
                  <button
                    type="button"
                    className={
                      ctrl.stage1CandidateCount === 2 ? "studio-ab-btn active" : "studio-ab-btn"
                    }
                    onClick={() => ctrl.setStage1CandidateCount(2)}
                  >
                    {t("studio.ab.compare2x")}
                  </button>
                </div>
              </div>

              {ctrl.activeTab === "apparel" && (
                <div className="studio-b-guide-lock-row">
                  <label className="studio-b-guide-lock-label">
                    <input
                      type="checkbox"
                      checked={ctrl.lockHemWithOverlay}
                      onChange={(event) => ctrl.setLockHemWithOverlay(event.target.checked)}
                    />
                    <span>{t("studio.overlay.lockAiHem")}</span>
                  </label>
                  {ctrl.overlayLayers.length > 0 && (
                    <button
                      type="button"
                      className="studio-b-nav-pill"
                      onClick={ctrl.clearOverlayLayers}
                    >
                      {t("studio.overlay.clearAll")}
                    </button>
                  )}
                </div>
              )}

              <div className="studio-estimate-bar">
                <span>
                  {stage1CostLabel}
                  {ctrl.stage1CandidateCount === 2 ? " · 2x A/B" : ""}
                </span>
                <label>
                  <input
                    type="checkbox"
                    checked={ctrl.forceRefresh}
                    onChange={(event) => ctrl.setForceRefresh(event.target.checked)}
                  />{" "}
                  {t("common.skipCache")}
                </label>
              </div>

              <button
                type="button"
                className="studio-b-cta"
                disabled={ctrl.generatingStage1}
                onClick={() =>
                  ctrl.activeTab === "outfit"
                    ? void ctrl.handleGenerateStage1Outfit()
                    : void ctrl.handleGenerateStage1Apparel()
                }
              >
                {ctrl.generatingStage1
                  ? t("studio.variantB.stage1GeneratingBtn")
                  : ctrl.activeTab === "outfit"
                    ? t("studio.variantB.stage1OutfitBtn")
                    : t("studio.variantB.stage1ApparelBtn")}
              </button>
            </footer>
          )}
        </div>

        <div className="studio-b-panel studio-b-lib-card">
          <div className="studio-b-section-head">
            <span>{t("studio.variantB.libraryTitle", { count: ctrl.looks.length })}</span>
            <button
              type="button"
              className="studio-b-nav-pill"
              onClick={() => setLookbookOpen(true)}
            >
              {t("studio.variantB.openLookbookBtn")}
            </button>
          </div>
          {ctrl.looks.length === 0 ? (
            <span style={{ color: "var(--sb-mute)", fontSize: 11 }}>
              {t("studio.variantB.libraryEmptyHint")}
            </span>
          ) : (
            <div className="studio-b-lib-row">
              {ctrl.looks.map((look) => (
                <button
                  key={look.id}
                  type="button"
                  className="studio-b-lib-item"
                  onClick={() => ctrl.handleRestoreLook(look)}
                >
                  <img src={assetUrl(look.anchorResultAssetId)} alt={look.title} />
                  <span>{look.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* NOWHERE® 1:1 3D Lookbook Carousel & Torn Receipt Modal */}
      {lookbookOpen && (
        <div
          className="studio-nowhere-overlay"
          role="dialog"
          aria-label={t("studio.variantB.lookbookAriaLabel")}
        >
          <div className="studio-nowhere-ring-stage">
            <div className="studio-nowhere-topbar">
              <span style={{ fontSize: 22, fontWeight: 300, letterSpacing: "-0.04em" }}>
                {t("studio.variantB.lookbookBrand")}
              </span>
              <button
                type="button"
                className="studio-nowhere-pill"
                onClick={() => setLookbookOpen(false)}
              >
                {t("studio.variantB.lookbookClose")}
              </button>
            </div>

            {lookbookEntries.length === 0 ? (
              <div style={{ textAlign: "center", padding: 48 }}>
                {t("studio.variantB.lookbookEmpty")}
              </div>
            ) : (
              <div className="studio-nowhere-carousel">
                {lookbookEntries.map((entry, idx) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={
                      idx === lookbookIdx ? "studio-nowhere-card" : "studio-nowhere-card dim"
                    }
                    onClick={() => setLookbookIdx(idx)}
                  >
                    <img src={entry.url} alt={entry.title} />
                    <span style={{ fontSize: 11, letterSpacing: "0.04em" }}>
                      {String(idx + 1).padStart(2, "0")} · {entry.title}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
              <span>
                {String(lookbookEntries.length === 0 ? 0 : lookbookIdx + 1).padStart(2, "0")} /{" "}
                {String(lookbookEntries.length).padStart(2, "0")}
              </span>
              <span>{t("studio.variantB.lookbookHint")}</span>
            </div>
          </div>

          <aside className="studio-nowhere-receipt" aria-label={t("studio.variantB.receiptSub")}>
            <div className="studio-nowhere-rule" style={{ textAlign: "center" }}>
              <div style={{ fontSize: 26, fontWeight: 300, letterSpacing: "-0.04em" }}>
                {t("studio.variantB.receiptBrand")}
              </div>
              <div style={{ fontSize: 11, letterSpacing: "0.06em" }}>
                {t("studio.variantB.receiptSub")}
              </div>
            </div>

            {lookbookEntries[lookbookIdx] && (
              <>
                <div className="studio-nowhere-rule">
                  <div style={{ fontSize: 12, fontWeight: 600 }}>
                    {t("studio.variantB.receiptLookPrefix", {
                      index: String(lookbookIdx + 1).padStart(2, "0"),
                      title: lookbookEntries[lookbookIdx]?.title,
                    })}
                  </div>
                  <div style={{ fontSize: 11, color: "#6f6f6f" }}>
                    {lookbookEntries[lookbookIdx]?.meta}
                  </div>
                </div>
                {lookbookEntries[lookbookIdx]?.details.map((line) => (
                  <div key={line} className="studio-nowhere-rule" style={{ fontSize: 11 }}>
                    {line}
                  </div>
                ))}
              </>
            )}

            <div className="studio-nowhere-barcode" />
            <div style={{ textAlign: "center", fontSize: 10, letterSpacing: "0.08em" }}>
              {t("studio.variantB.receiptFooter")}
            </div>
          </aside>
        </div>
      )}

      {/* wave0-slot replaced with Gallery + Lightbox */}
      <StudioOutputsModal
        open={ctrl.isOutputsOpen}
        theme="maison"
        batches={ctrl.outputBatches}
        activeLightboxBatchId={ctrl.activeLightboxBatchId}
        initialFocusIndex={ctrl.activeLightboxFocusIndex}
        activeAnchorAssetId={ctrl.anchor?.assetId}
        submittingWinner={ctrl.submittingWinner}
        onCloseGallery={ctrl.closeOutputsGallery}
        onOpenLightbox={ctrl.openBatchLightbox}
        onCloseLightbox={ctrl.closeBatchLightbox}
        onSetAnchor={ctrl.promoteCandidateToAnchor}
        onSelectWinner={(batchId, candidate, reasons) =>
          void ctrl.selectABWinner(batchId, candidate, reasons)
        }
        onDeleteBatch={(batchId) => void ctrl.deleteOutputBatch(batchId)}
      />

      <input
        ref={subjectInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void ctrl.handleUploadSubjectFile(file);
          event.target.value = "";
        }}
      />
      <input
        ref={garmentInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void ctrl.handleUploadGarmentFile(file);
          event.target.value = "";
        }}
      />
    </div>
  );
}
