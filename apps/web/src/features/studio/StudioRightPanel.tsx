import { useRef } from "react";
import {
  type ABMode,
  assetUrl,
  type FitStyle,
  type MotionMode,
  type MotionPresetId,
  type PosePresetId,
  type PreviewEstimate,
  type PreviewStatus,
  type ScenePresetItem,
  type WardrobeItem,
} from "../../api";
import { CameraDistanceBar } from "../../components/CameraDistanceBar";
import { type I18nKey, useI18n } from "../../lib/i18n";
import type { PhotoCameraMeta } from "../../lib/photoStore";
import { formatEstimateBadgeText } from "../../lib/preview";
import type { ProportionResult } from "../../lib/proportion";
import { usePhotoUrl } from "../../lib/useObjectUrl";
import { encodeOverlayDragPayload, OVERLAY_DRAG_MIME } from "./overlay/overlayCompositor";
import type { OverlayDragPayload } from "./overlay/overlayTypes";
import { StudioMotionPanel } from "./StudioMotionPanel";
import {
  POSE_PRESETS,
  STUDIO_WARDROBE_CATEGORIES,
  type StudioAccordionKey,
  type StudioAnchorState,
  type StudioApparelFormState,
  type StudioCompareGarmentForm,
  type StudioMotionResult,
  type StudioTabId,
} from "./types";

const CATEGORY_KEY_MAP: Readonly<Record<string, I18nKey>> = {
  all: "studio.categories.all",
  top: "studio.categories.top",
  outerwear: "studio.categories.outerwear",
  bottom: "studio.categories.bottom",
  dress: "studio.categories.dress",
  shoes: "studio.categories.shoes",
  bag: "studio.categories.bag",
  accessory: "studio.categories.accessory",
};

const POSE_KEYS: Readonly<
  Record<PosePresetId, { readonly label: I18nKey; readonly desc: I18nKey }>
> = {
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
};

export interface StudioRightPanelProps {
  readonly activeTab: StudioTabId;
  readonly previewStatus?: PreviewStatus;
  readonly subjectPhotoId?: string;
  readonly profileFullBodyId?: string;
  readonly profilePortraitId?: string;
  readonly onSelectSubjectPhoto: (id: string) => void;
  readonly onUploadSubjectFile: (file: File) => void;
  readonly calFraming: "full_body" | "half_body";
  readonly onChangeCalFraming: (framing: "full_body" | "half_body") => void;
  readonly calibrationOpen: boolean;
  readonly onToggleCalibration: () => void;
  readonly onResetAnchors: () => void;
  readonly cameraMeta: PhotoCameraMeta;
  readonly onChangeCameraMeta: (meta: PhotoCameraMeta) => void;
  readonly proportion?: ProportionResult;
  readonly wardrobeItems: readonly WardrobeItem[];
  readonly wardrobeCategory: string;
  readonly onChangeWardrobeCategory: (category: string) => void;
  readonly apparelForm: StudioApparelFormState;
  readonly onChangeApparelForm: (
    updater: (prev: StudioApparelFormState) => StudioApparelFormState,
  ) => void;
  readonly onUploadGarmentFile: (file: File) => void;
  readonly openAccordion: StudioAccordionKey | null;
  readonly onToggleAccordion: (key: StudioAccordionKey) => void;
  readonly forceRefresh: boolean;
  readonly onToggleForceRefresh: (value: boolean) => void;
  readonly stage1Estimate?: PreviewEstimate;
  readonly estimatingStage1: boolean;
  readonly generatingStage1: boolean;
  readonly onEstimateStage1Apparel: () => void;
  readonly onGenerateStage1Apparel: () => void;
  readonly selectedOutfitItems: readonly WardrobeItem[];
  readonly onToggleOutfitItem: (item: WardrobeItem) => void;
  readonly onEstimateStage1Outfit: () => void;
  readonly onGenerateStage1Outfit: () => void;
  readonly anchor?: StudioAnchorState;
  readonly activePosePreset: PosePresetId;
  readonly onSelectPosePreset: (preset: PosePresetId) => void;
  readonly scenePresets: readonly ScenePresetItem[];
  readonly selectedScenePresetId: string;
  readonly onSelectScenePreset: (id: string) => void;
  readonly customPoseNote: string;
  readonly onChangeCustomPoseNote: (value: string) => void;
  readonly poseQuality: "low" | "medium" | "high";
  readonly onChangePoseQuality: (value: "low" | "medium" | "high") => void;
  readonly derivedPoses: Partial<Record<PosePresetId, { readonly assetId: string }>>;
  readonly poseEstimate?: PreviewEstimate;
  readonly estimatingPose: boolean;
  readonly derivingPose: boolean;
  readonly onEstimatePose: () => void;
  readonly onDerivePose: () => void;
  readonly motionMode: MotionMode;
  readonly onChangeMotionMode: (mode: MotionMode) => void;
  readonly motionPreset: MotionPresetId;
  readonly onChangeMotionPreset: (preset: MotionPresetId) => void;
  readonly motionDurationSec: 3 | 5;
  readonly onChangeDurationSec: (sec: 3 | 5) => void;
  readonly motionStartAssetId: string;
  readonly onChangeStartAssetId: (assetId: string) => void;
  readonly motionEndAssetId: string;
  readonly onChangeEndAssetId: (assetId: string) => void;
  readonly customMotionNote: string;
  readonly onChangeCustomMotionNote: (note: string) => void;
  readonly motionEstimate?: {
    readonly configured: boolean;
    readonly cacheHit: boolean;
    readonly available?: boolean;
    readonly reason?: string;
    readonly resolution: { readonly width: number; readonly height: number };
    readonly estimatedCostCny?: { readonly min: number; readonly max: number };
    readonly estimatedCostUsd?: { readonly min: number; readonly max: number };
    readonly currencyDisplay?: string;
    readonly error?: { readonly code: string; readonly retryable: boolean };
  };
  readonly motionResult: StudioMotionResult;
  readonly estimatingMotion: boolean;
  readonly creatingMotion: boolean;
  readonly onEstimateMotion: () => void;
  readonly onCreateMotion: () => void;
  readonly onViewMotionInStage: () => void;
  readonly onJumpTab: (tab: StudioTabId) => void;
  readonly onOpenLibrary: () => void;
  readonly preferenceSummaryLine?: string;
  readonly stage1CandidateCount: 1 | 2;
  readonly onChangeStage1CandidateCount: (count: 1 | 2) => void;
  readonly stage1ABMode: ABMode;
  readonly onChangeStage1ABMode: (mode: ABMode) => void;
  readonly compareGarmentForm: StudioCompareGarmentForm;
  readonly onChangeCompareGarmentForm: (
    updater: (prev: StudioCompareGarmentForm) => StudioCompareGarmentForm,
  ) => void;
  readonly poseCandidateCount: 1 | 2;
  readonly onChangePoseCandidateCount: (count: 1 | 2) => void;
  readonly overlayLayerCount: number;
  readonly lockHemWithOverlay: boolean;
  readonly onToggleLockHemWithOverlay: (value: boolean) => void;
  readonly onApplyPayloadToOverlay: (payload: OverlayDragPayload) => void;
  readonly onApplyWardrobeItemToOverlay: (item: WardrobeItem) => void;
  readonly onClearOverlayLayers: () => void;
}

export function StudioRightPanel(props: StudioRightPanelProps) {
  const { locale, t } = useI18n();
  const subjectFileRef = useRef<HTMLInputElement>(null);
  const garmentFileRef = useRef<HTMLInputElement>(null);
  const localGarmentUrl = usePhotoUrl(props.apparelForm.garmentPhotoId);
  const garmentPreviewUrl =
    localGarmentUrl ??
    (props.apparelForm.garmentAssetId ? assetUrl(props.apparelForm.garmentAssetId) : undefined);

  const filteredWardrobe =
    props.wardrobeCategory === "all"
      ? props.wardrobeItems
      : props.wardrobeItems.filter((item) => item.category === props.wardrobeCategory);

  const selectedOutfitIdSet = new Set(props.selectedOutfitItems.map((item) => item.id));
  const stage1CostLabel = formatEstimateBadgeText(
    props.stage1Estimate,
    props.previewStatus,
    locale,
  );
  const poseCostLabel = formatEstimateBadgeText(props.poseEstimate, props.previewStatus, locale);

  const categoryLabel = (category: string) => {
    const key = CATEGORY_KEY_MAP[category];
    return key ? t(key) : category;
  };

  const sceneDisplayName = (scene: ScenePresetItem) => {
    if (scene.id === "keep_original") return t("studio.poses.scenePreserveOriginal");
    if (scene.id === "minimal_studio") return t("studio.poses.sceneMinimalGrey");
    return scene.name;
  };

  const isOutfit = props.activeTab === "outfit";
  const stage1Unavailable = isOutfit && props.selectedOutfitItems.length === 0;

  return (
    <aside
      className="studio-glass studio-right-panel"
      aria-label={t("studio.calibration.panelAriaLabel")}
    >
      {props.activeTab !== "motion" && (
        <header className="studio-panel-header">
          <h3 className="studio-panel-title">{t(`studio.${props.activeTab}.panelTitle`)}</h3>
          <span className="studio-panel-note">
            +{" "}
            {props.activeTab === "outfit"
              ? t("studio.outfit.selectedCount", { count: props.selectedOutfitItems.length })
              : t(`studio.${props.activeTab}.panelSubtitle`)}
          </span>
        </header>
      )}
      <div className="studio-panel-body" key={props.activeTab}>
        {props.activeTab === "calibration" && (
          <>
            <div className="studio-section">
              <span className="studio-panel-note">{t("studio.calibration.selectSubject")}</span>
              <div className="studio-btn-row">
                {props.profileFullBodyId && (
                  <button
                    type="button"
                    className={
                      props.subjectPhotoId === props.profileFullBodyId
                        ? "studio-btn primary"
                        : "studio-btn"
                    }
                    onClick={() => props.onSelectSubjectPhoto(props.profileFullBodyId as string)}
                  >
                    {t("studio.calibration.profileFullBody")}
                  </button>
                )}
                {props.profilePortraitId && (
                  <button
                    type="button"
                    className={
                      props.subjectPhotoId === props.profilePortraitId
                        ? "studio-btn primary"
                        : "studio-btn"
                    }
                    onClick={() => props.onSelectSubjectPhoto(props.profilePortraitId as string)}
                  >
                    {t("studio.calibration.profilePortrait")}
                  </button>
                )}
                <button
                  type="button"
                  className="studio-btn"
                  onClick={() => subjectFileRef.current?.click()}
                >
                  {t("studio.calibration.uploadLocal")}
                </button>
              </div>
              <input
                ref={subjectFileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    props.onUploadSubjectFile(file);
                  }
                  event.target.value = "";
                }}
              />
            </div>

            <div className="studio-section">
              <span className="studio-panel-note">{t("studio.calibration.framingAndGuides")}</span>
              <div className="studio-btn-row">
                <button
                  type="button"
                  className={props.calFraming === "full_body" ? "studio-btn primary" : "studio-btn"}
                  onClick={() => props.onChangeCalFraming("full_body")}
                >
                  {t("studio.calibration.fullBody")}
                </button>
                <button
                  type="button"
                  className={props.calFraming === "half_body" ? "studio-btn primary" : "studio-btn"}
                  onClick={() => props.onChangeCalFraming("half_body")}
                >
                  {t("studio.calibration.halfBody")}
                </button>
                <button
                  type="button"
                  className={props.calibrationOpen ? "studio-btn primary" : "studio-btn"}
                  onClick={props.onToggleCalibration}
                >
                  {props.calibrationOpen
                    ? t("studio.calibration.finishCalibration")
                    : t("studio.calibration.dragGuides")}
                </button>
                <button type="button" className="studio-btn" onClick={props.onResetAnchors}>
                  {t("studio.calibration.resetAnchors")}
                </button>
              </div>
            </div>

            <CameraDistanceBar
              theme="glass"
              hasPhoto={Boolean(props.subjectPhotoId)}
              value={props.cameraMeta}
              onChange={props.onChangeCameraMeta}
              derivedDistanceM={
                props.proportion?.cameraPerspective?.estimatedDistanceCm
                  ? props.proportion.cameraPerspective.estimatedDistanceCm / 100
                  : undefined
              }
              pitchLabel={
                props.proportion?.cameraPerspective?.pitchAngle === "top_down"
                  ? t("studio.camera.pitchTopDown")
                  : props.proportion?.cameraPerspective?.pitchAngle === "low_angle"
                    ? t("studio.camera.pitchLowAngle")
                    : undefined
              }
            />

            {props.proportion && (
              <div className="studio-acc-item">
                <div className="studio-acc-head">
                  <span>{t("studio.calibration.physicsReadout")}</span>
                  <span>
                    {props.proportion.hemZone ?? t("studio.calibration.calibratedFallback")}
                  </span>
                </div>
                <div className="studio-acc-body">
                  <div>{props.proportion.hemPlacementDescription}</div>
                  <div>
                    {t("studio.calibration.scaleAndConfidence", {
                      pxPerCm: props.proportion.pxPerCmY.toFixed(2),
                      confidence: props.proportion.confidence,
                    })}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {props.activeTab === "apparel" && (
          <>
            {props.preferenceSummaryLine && (
              <div className="studio-pref-hint" role="status">
                <span className="studio-pref-dot" aria-hidden="true" />
                <span>{props.preferenceSummaryLine}</span>
              </div>
            )}

            <div className="studio-section">
              <div className="studio-btn-row">
                <button
                  type="button"
                  className="studio-btn"
                  onClick={() => garmentFileRef.current?.click()}
                >
                  {garmentPreviewUrl
                    ? t("studio.apparel.replaceGarment")
                    : t("studio.apparel.uploadGarment")}
                </button>
                <button
                  type="button"
                  className={
                    props.apparelForm.garmentRefRole === "garment"
                      ? "studio-btn primary"
                      : "studio-btn"
                  }
                  onClick={() =>
                    props.onChangeApparelForm((prev) => ({ ...prev, garmentRefRole: "garment" }))
                  }
                >
                  {t("studio.apparel.roleGarment")}
                </button>
                <button
                  type="button"
                  className={
                    props.apparelForm.garmentRefRole === "size_chart"
                      ? "studio-btn primary"
                      : "studio-btn"
                  }
                  onClick={() =>
                    props.onChangeApparelForm((prev) => ({ ...prev, garmentRefRole: "size_chart" }))
                  }
                >
                  {t("studio.apparel.roleSizeChart")}
                </button>
              </div>
              <input
                ref={garmentFileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    props.onUploadGarmentFile(file);
                  }
                  event.target.value = "";
                }}
              />
              {garmentPreviewUrl && (
                <div className="studio-anchor-preview">
                  <button
                    type="button"
                    className="studio-anchor-preview-btn"
                    draggable
                    onDragStart={(event) => {
                      const payload = encodeOverlayDragPayload({
                        itemId: props.apparelForm.selectedWardrobeItemId,
                        name:
                          props.apparelForm.title || t("studio.apparel.uploadedGarmentFallback"),
                        category: "top",
                        rawSrc: garmentPreviewUrl,
                        brand: props.apparelForm.brand,
                        selectedSize: props.apparelForm.selectedSize,
                        garmentLengthCm: props.apparelForm.garmentLengthCm,
                        garmentShoulderCm: props.apparelForm.garmentShoulderCm,
                        garmentChestCm: props.apparelForm.garmentChestCm,
                        sleeveLengthCm: props.apparelForm.sleeveLengthCm,
                      });
                      event.dataTransfer.setData(OVERLAY_DRAG_MIME, payload);
                      event.dataTransfer.effectAllowed = "copy";
                    }}
                    onClick={() =>
                      props.onApplyPayloadToOverlay({
                        itemId: props.apparelForm.selectedWardrobeItemId,
                        name:
                          props.apparelForm.title || t("studio.apparel.uploadedGarmentFallback"),
                        category: "top",
                        rawSrc: garmentPreviewUrl,
                        brand: props.apparelForm.brand,
                        selectedSize: props.apparelForm.selectedSize,
                        garmentLengthCm: props.apparelForm.garmentLengthCm,
                        garmentShoulderCm: props.apparelForm.garmentShoulderCm,
                        garmentChestCm: props.apparelForm.garmentChestCm,
                        sleeveLengthCm: props.apparelForm.sleeveLengthCm,
                      })
                    }
                  >
                    <img src={garmentPreviewUrl} alt={t("studio.apparel.selectedGarmentAlt")} />
                  </button>
                  <div>
                    <div className="studio-pose-card-title">
                      {props.apparelForm.title || t("studio.apparel.uploadedGarmentFallback")}
                    </div>
                    <div className="studio-pose-card-desc">
                      {t("studio.apparel.roleLabel")}
                      {props.apparelForm.garmentRefRole === "size_chart"
                        ? t("studio.apparel.roleDescSizeChart")
                        : t("studio.apparel.roleDescGarment")}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ marginLeft: "auto", flexShrink: 0 }}
                    onClick={() =>
                      props.onApplyPayloadToOverlay({
                        itemId: props.apparelForm.selectedWardrobeItemId,
                        name:
                          props.apparelForm.title || t("studio.apparel.uploadedGarmentFallback"),
                        category: "top",
                        rawSrc: garmentPreviewUrl,
                        brand: props.apparelForm.brand,
                        selectedSize: props.apparelForm.selectedSize,
                        garmentLengthCm: props.apparelForm.garmentLengthCm,
                        garmentShoulderCm: props.apparelForm.garmentShoulderCm,
                        garmentChestCm: props.apparelForm.garmentChestCm,
                        sleeveLengthCm: props.apparelForm.sleeveLengthCm,
                      })
                    }
                  >
                    {t("studio.overlay.applyNow")}
                  </button>
                </div>
              )}
            </div>

            <div className="studio-section">
              <span className="studio-panel-note">
                {t("studio.apparel.wardrobeTitle", { count: filteredWardrobe.length })}
              </span>
              <div className="studio-chips">
                {STUDIO_WARDROBE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={
                      props.wardrobeCategory === cat.id ? "studio-chip active" : "studio-chip"
                    }
                    onClick={() => props.onChangeWardrobeCategory(cat.id)}
                  >
                    {categoryLabel(cat.id)}
                  </button>
                ))}
              </div>
              <div className="studio-wardrobe-grid">
                {filteredWardrobe.map((item) => (
                  <div
                    key={item.id}
                    className={
                      props.apparelForm.selectedWardrobeItemId === item.id
                        ? "studio-item-card active"
                        : "studio-item-card"
                    }
                  >
                    <button
                      type="button"
                      className="studio-item-card-main"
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
                      onClick={() =>
                        props.onChangeApparelForm((prev) => ({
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
                          sleeveLengthCm: item.measurements.sleeveLengthCm ?? prev.sleeveLengthCm,
                        }))
                      }
                    >
                      {item.assetId ? (
                        <img src={assetUrl(item.assetId)} alt={item.title} />
                      ) : (
                        <span className="studio-avatar-empty">{t("common.noImage")}</span>
                      )}
                      <span className="studio-item-card-name">{item.title}</span>
                    </button>
                    {item.assetId && (
                      <button
                        type="button"
                        className="studio-item-try-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onApplyWardrobeItemToOverlay(item);
                        }}
                      >
                        {t("studio.overlay.applyNow")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="studio-accordion">
              <div className="studio-acc-item">
                <button
                  type="button"
                  className="studio-acc-head"
                  onClick={() => props.onToggleAccordion("piece")}
                >
                  <span>{t("studio.apparel.accPiece")}</span>
                  <span>
                    {props.openAccordion === "piece" ? t("common.collapse") : t("common.expand")}
                  </span>
                </button>
                {props.openAccordion === "piece" && (
                  <div className="studio-acc-body">
                    <div className="studio-field-grid studio-piece-fields">
                      <label className="studio-field full">
                        <span>{t("studio.apparel.fieldTitle")}</span>
                        <input
                          className="studio-input"
                          value={props.apparelForm.title}
                          placeholder={t("studio.apparel.fieldTitlePlaceholder")}
                          onChange={(event) =>
                            props.onChangeApparelForm((prev) => ({
                              ...prev,
                              title: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldLength")}</span>
                        <input
                          className="studio-input"
                          type="number"
                          min={20}
                          max={160}
                          value={props.apparelForm.garmentLengthCm}
                          onChange={(event) => {
                            const num = Number(event.target.value);
                            if (Number.isFinite(num) && num > 0) {
                              props.onChangeApparelForm((prev) => ({
                                ...prev,
                                garmentLengthCm: num,
                              }));
                            }
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldChest")}</span>
                        <input
                          className="studio-input"
                          type="number"
                          min={50}
                          max={180}
                          value={props.apparelForm.garmentChestCm}
                          onChange={(event) => {
                            const num = Number(event.target.value);
                            if (Number.isFinite(num) && num > 0) {
                              props.onChangeApparelForm((prev) => ({
                                ...prev,
                                garmentChestCm: num,
                              }));
                            }
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldShoulder")}</span>
                        <input
                          className="studio-input"
                          type="number"
                          min={25}
                          max={80}
                          value={props.apparelForm.garmentShoulderCm}
                          onChange={(event) => {
                            const num = Number(event.target.value);
                            if (Number.isFinite(num) && num > 0) {
                              props.onChangeApparelForm((prev) => ({
                                ...prev,
                                garmentShoulderCm: num,
                              }));
                            }
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldSleeve")}</span>
                        <input
                          className="studio-input"
                          type="number"
                          min={10}
                          max={100}
                          value={props.apparelForm.sleeveLengthCm ?? ""}
                          placeholder={t("studio.apparel.fieldSleevePlaceholder")}
                          onChange={(event) => {
                            const raw = event.target.value.trim();
                            props.onChangeApparelForm((prev) => ({
                              ...prev,
                              sleeveLengthCm: raw ? Number(raw) : undefined,
                            }));
                          }}
                        />
                      </label>
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldSize")}</span>
                        <input
                          className="studio-input"
                          value={props.apparelForm.selectedSize}
                          placeholder={t("studio.apparel.fieldSizePlaceholder")}
                          onChange={(event) =>
                            props.onChangeApparelForm((prev) => ({
                              ...prev,
                              selectedSize: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldFit")}</span>
                        <select
                          className="studio-select"
                          value={props.apparelForm.fitStyle}
                          onChange={(event) =>
                            props.onChangeApparelForm((prev) => ({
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
                      <label className="studio-field">
                        <span>{t("studio.apparel.fieldFabric")}</span>
                        <input
                          className="studio-input"
                          value={props.apparelForm.fabric}
                          placeholder={t("studio.apparel.fieldFabricPlaceholder")}
                          onChange={(event) =>
                            props.onChangeApparelForm((prev) => ({
                              ...prev,
                              fabric: event.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="studio-acc-item">
                <button
                  type="button"
                  className="studio-acc-head"
                  onClick={() => props.onToggleAccordion("physics")}
                >
                  <span>{t("studio.apparel.accPhysics")}</span>
                  <span>
                    {props.openAccordion === "physics" ? t("common.collapse") : t("common.expand")}
                  </span>
                </button>
                {props.openAccordion === "physics" && (
                  <div className="studio-acc-body">
                    {props.proportion ? (
                      <>
                        <div>{props.proportion.hemPlacementDescription}</div>
                        <div>
                          {t("studio.apparel.physicsDetail", {
                            zone: props.proportion.hemZone ?? "calibrated",
                            bottomY: props.proportion.anchor.bottomY.toFixed(3),
                          })}
                        </div>
                      </>
                    ) : (
                      <div>{t("studio.apparel.physicsEmptyHint")}</div>
                    )}
                  </div>
                )}
              </div>

              <div className="studio-acc-item">
                <button
                  type="button"
                  className="studio-acc-head"
                  onClick={() => props.onToggleAccordion("advice")}
                >
                  <span>{t("studio.apparel.accAdvice")}</span>
                  <span>
                    {props.openAccordion === "advice" ? t("common.collapse") : t("common.expand")}
                  </span>
                </button>
                {props.openAccordion === "advice" && (
                  <div className="studio-acc-body">
                    <div>{t("studio.apparel.adviceBody")}</div>
                  </div>
                )}
              </div>
            </div>

            {props.stage1CandidateCount === 2 && (
              <div className="studio-section">
                <div className="studio-ab-row">
                  <span className="studio-panel-note">{t("studio.ab.strategyLabel")}</span>
                  <div className="studio-ab-seg">
                    <button
                      type="button"
                      className={
                        props.stage1ABMode === "same_spec"
                          ? "studio-ab-btn active"
                          : "studio-ab-btn"
                      }
                      onClick={() => props.onChangeStage1ABMode("same_spec")}
                    >
                      {t("studio.ab.sameSpec")}
                    </button>
                    <button
                      type="button"
                      className={
                        props.stage1ABMode === "compare_spec"
                          ? "studio-ab-btn active"
                          : "studio-ab-btn"
                      }
                      onClick={() => props.onChangeStage1ABMode("compare_spec")}
                    >
                      {t("studio.ab.compareSpec")}
                    </button>
                  </div>
                </div>

                {props.stage1ABMode === "compare_spec" && (
                  <div className="studio-ab-compare-grid">
                    <label className="studio-field">
                      <span>{t("studio.ab.optionBSize")}</span>
                      <input
                        className="studio-input"
                        value={props.compareGarmentForm.selectedSize}
                        placeholder="L / XL"
                        onChange={(event) =>
                          props.onChangeCompareGarmentForm((prev) => ({
                            ...prev,
                            selectedSize: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label className="studio-field">
                      <span>{t("studio.apparel.fieldLength")}</span>
                      <input
                        className="studio-input"
                        type="number"
                        min={20}
                        max={160}
                        value={props.compareGarmentForm.garmentLengthCm}
                        onChange={(event) => {
                          const num = Number(event.target.value);
                          if (Number.isFinite(num) && num > 0) {
                            props.onChangeCompareGarmentForm((prev) => ({
                              ...prev,
                              garmentLengthCm: num,
                            }));
                          }
                        }}
                      />
                    </label>
                    <label className="studio-field">
                      <span>{t("studio.apparel.fieldChest")}</span>
                      <input
                        className="studio-input"
                        type="number"
                        min={50}
                        max={180}
                        value={props.compareGarmentForm.garmentChestCm}
                        onChange={(event) => {
                          const num = Number(event.target.value);
                          if (Number.isFinite(num) && num > 0) {
                            props.onChangeCompareGarmentForm((prev) => ({
                              ...prev,
                              garmentChestCm: num,
                            }));
                          }
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {props.activeTab === "outfit" && (
          <>
            <div className="studio-section">
              <div className="studio-chips">
                {STUDIO_WARDROBE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={
                      props.wardrobeCategory === cat.id ? "studio-chip active" : "studio-chip"
                    }
                    onClick={() => props.onChangeWardrobeCategory(cat.id)}
                  >
                    {categoryLabel(cat.id)}
                  </button>
                ))}
              </div>
              <div className="studio-wardrobe-grid">
                {filteredWardrobe.map((item) => (
                  <div
                    key={item.id}
                    className={
                      selectedOutfitIdSet.has(item.id)
                        ? "studio-item-card active"
                        : "studio-item-card"
                    }
                  >
                    <button
                      type="button"
                      className="studio-item-card-main"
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
                      onClick={() => props.onToggleOutfitItem(item)}
                    >
                      {item.assetId ? (
                        <img src={assetUrl(item.assetId)} alt={item.title} />
                      ) : (
                        <span className="studio-avatar-empty">{t("common.noImage")}</span>
                      )}
                      <span className="studio-item-card-name">{item.title}</span>
                    </button>
                    {item.assetId && (
                      <button
                        type="button"
                        className="studio-item-try-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onApplyWardrobeItemToOverlay(item);
                        }}
                      >
                        {t("studio.overlay.applyNow")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="studio-section">
              <span className="studio-panel-note">{t("studio.outfit.currentSlots")}</span>
              {props.selectedOutfitItems.length === 0 ? (
                <div className="studio-acc-item">
                  <div className="studio-acc-body">{t("studio.outfit.emptySlotsHint")}</div>
                </div>
              ) : (
                props.selectedOutfitItems.map((item) => (
                  <div key={item.id} className="studio-acc-item">
                    <div className="studio-acc-head">
                      <span>
                        [{categoryLabel(item.category)}] {item.title}
                      </span>
                      <button
                        type="button"
                        className="studio-look-del"
                        onClick={() => props.onToggleOutfitItem(item)}
                      >
                        {t("common.remove")}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {props.activeTab === "poses" && (
          <>
            {props.anchor ? (
              <div className="studio-anchor-preview">
                <img src={props.anchor.url} alt={t("studio.poses.lockedAnchorAlt")} />
                <div>
                  <div className="studio-pose-card-title">
                    {t("studio.poses.lockedAnchorTitle")}
                  </div>
                  <div className="studio-pose-card-desc">{props.anchor.garmentSummary}</div>
                </div>
              </div>
            ) : (
              <div className="studio-acc-item">
                <div className="studio-acc-body">
                  <div>{t("studio.poses.emptyAnchorHint")}</div>
                  <div className="studio-btn-row" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="studio-btn primary"
                      onClick={() => props.onJumpTab("apparel")}
                    >
                      {t("studio.poses.goToApparel")}
                    </button>
                    <button type="button" className="studio-btn" onClick={props.onOpenLibrary}>
                      {t("studio.poses.loadFromLibrary")}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="studio-section">
              <span className="studio-panel-note">{t("studio.poses.sceneLabel")}</span>
              <div className="studio-chips">
                {props.scenePresets.map((scene) => (
                  <button
                    key={scene.id}
                    type="button"
                    title={scene.description}
                    className={
                      props.selectedScenePresetId === scene.id
                        ? "studio-chip active"
                        : "studio-chip"
                    }
                    onClick={() => props.onSelectScenePreset(scene.id)}
                  >
                    {sceneDisplayName(scene)}
                    {scene.source === "folder" ? t("studio.poses.sceneExtensionTag") : ""}
                  </button>
                ))}
              </div>
            </div>

            <div className="studio-pose-grid">
              {POSE_PRESETS.map((preset) => {
                const derived = Boolean(props.derivedPoses[preset.id]);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={
                      props.activePosePreset === preset.id
                        ? "studio-pose-card active"
                        : "studio-pose-card"
                    }
                    onClick={() => props.onSelectPosePreset(preset.id)}
                  >
                    <div>
                      <span className="studio-pose-card-title">
                        {t(POSE_KEYS[preset.id].label)}
                      </span>
                      <span className="studio-pose-card-desc">{t(POSE_KEYS[preset.id].desc)}</span>
                    </div>
                    {derived && (
                      <span className="studio-tag-pill">{t("studio.poses.derivedBadge")}</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="studio-section">
              <label className="studio-field">
                <span>{t("studio.poses.customNoteLabel")}</span>
                <input
                  className="studio-input"
                  value={props.customPoseNote}
                  placeholder={t("studio.poses.customNotePlaceholder")}
                  onChange={(event) => props.onChangeCustomPoseNote(event.target.value)}
                />
              </label>
              <label className="studio-field">
                <span>{t("studio.poses.qualityLabel")}</span>
                <select
                  className="studio-select"
                  value={props.poseQuality}
                  onChange={(event) =>
                    props.onChangePoseQuality(event.target.value as "low" | "medium" | "high")
                  }
                >
                  <option value="low">{t("studio.poses.qualityLow")}</option>
                  <option value="medium">{t("studio.poses.qualityMedium")}</option>
                  <option value="high">{t("studio.poses.qualityHigh")}</option>
                </select>
              </label>
            </div>

            <div className="studio-section">
              <div className="studio-ab-row">
                <span className="studio-panel-note">{t("studio.ab.poseCountLabel")}</span>
                <div className="studio-ab-seg">
                  <button
                    type="button"
                    className={
                      props.poseCandidateCount === 1 ? "studio-ab-btn active" : "studio-ab-btn"
                    }
                    onClick={() => props.onChangePoseCandidateCount(1)}
                  >
                    {t("studio.ab.single1x")}
                  </button>
                  <button
                    type="button"
                    className={
                      props.poseCandidateCount === 2 ? "studio-ab-btn active" : "studio-ab-btn"
                    }
                    onClick={() => props.onChangePoseCandidateCount(2)}
                  >
                    {t("studio.ab.compare2x")}
                  </button>
                </div>
              </div>
            </div>

            <div className="studio-estimate-bar">
              <span>
                {poseCostLabel}
                {props.poseCandidateCount === 2 ? " · 2x A/B" : ""}
              </span>
              <label>
                <input
                  type="checkbox"
                  checked={props.forceRefresh}
                  onChange={(event) => props.onToggleForceRefresh(event.target.checked)}
                />{" "}
                {t("common.skipCache")}
              </label>
            </div>

            <div className="studio-btn-row">
              <button
                type="button"
                className="studio-btn"
                disabled={!props.anchor || props.estimatingPose || props.derivingPose}
                onClick={props.onEstimatePose}
              >
                {props.estimatingPose ? t("common.estimating") : t("studio.poses.estimateBtn")}
              </button>
              <button
                type="button"
                className="studio-btn primary"
                disabled={!props.anchor || props.derivingPose}
                onClick={props.onDerivePose}
              >
                {props.derivingPose ? t("studio.poses.derivingBtn") : t("studio.poses.deriveBtn")}
              </button>
            </div>
          </>
        )}

        {props.activeTab === "motion" && (
          <StudioMotionPanel
            anchor={props.anchor}
            derivedPoses={props.derivedPoses}
            motionMode={props.motionMode}
            onChangeMotionMode={props.onChangeMotionMode}
            motionPreset={props.motionPreset}
            onChangeMotionPreset={props.onChangeMotionPreset}
            motionDurationSec={props.motionDurationSec}
            onChangeDurationSec={props.onChangeDurationSec}
            motionStartAssetId={props.motionStartAssetId}
            onChangeStartAssetId={props.onChangeStartAssetId}
            motionEndAssetId={props.motionEndAssetId}
            onChangeEndAssetId={props.onChangeEndAssetId}
            customMotionNote={props.customMotionNote}
            onChangeCustomMotionNote={props.onChangeCustomMotionNote}
            forceRefresh={props.forceRefresh}
            onToggleForceRefresh={props.onToggleForceRefresh}
            motionEstimate={props.motionEstimate}
            motionResult={props.motionResult}
            estimatingMotion={props.estimatingMotion}
            creatingMotion={props.creatingMotion}
            onEstimateMotion={props.onEstimateMotion}
            onCreateMotion={props.onCreateMotion}
            onViewMotionInStage={props.onViewMotionInStage}
          />
        )}
      </div>
      {(props.activeTab === "apparel" || isOutfit) && (
        <footer className="studio-panel-footer">
          <div className="studio-ab-row">
            <span className="studio-panel-note">{t("studio.ab.modeLabel")}</span>
            <div className="studio-ab-seg">
              <button
                type="button"
                className={
                  props.stage1CandidateCount === 1 ? "studio-ab-btn active" : "studio-ab-btn"
                }
                onClick={() => props.onChangeStage1CandidateCount(1)}
              >
                {t("studio.ab.single1x")}
              </button>
              <button
                type="button"
                className={
                  props.stage1CandidateCount === 2 ? "studio-ab-btn active" : "studio-ab-btn"
                }
                onClick={() => props.onChangeStage1CandidateCount(2)}
              >
                {t("studio.ab.compare2x")}
              </button>
            </div>
          </div>
          {!isOutfit && (
            <div className="studio-guide-lock-row">
              <label className="studio-guide-lock-label">
                <input
                  type="checkbox"
                  checked={props.lockHemWithOverlay}
                  onChange={(event) => props.onToggleLockHemWithOverlay(event.target.checked)}
                />
                <span>{t("studio.overlay.lockAiHem")}</span>
              </label>
              {props.overlayLayerCount > 0 && (
                <button
                  type="button"
                  className="studio-look-del"
                  onClick={props.onClearOverlayLayers}
                >
                  {t("studio.overlay.clearAll")}
                </button>
              )}
            </div>
          )}
          <div className="studio-estimate-bar" aria-live="polite">
            <span>
              {stage1CostLabel}
              {props.stage1CandidateCount === 2 ? " · 2x A/B" : ""}
            </span>
            <label>
              <input
                type="checkbox"
                checked={props.forceRefresh}
                onChange={(event) => props.onToggleForceRefresh(event.target.checked)}
              />{" "}
              {t("common.skipCache")}
            </label>
          </div>

          <div className="studio-btn-row">
            <button
              type="button"
              className="studio-btn"
              disabled={stage1Unavailable || props.estimatingStage1 || props.generatingStage1}
              onClick={isOutfit ? props.onEstimateStage1Outfit : props.onEstimateStage1Apparel}
            >
              {props.estimatingStage1
                ? t("common.estimating")
                : t(isOutfit ? "studio.outfit.estimateBtn" : "studio.apparel.estimateBtn")}
            </button>
            <button
              type="button"
              className="studio-btn primary"
              disabled={stage1Unavailable || props.generatingStage1}
              onClick={isOutfit ? props.onGenerateStage1Outfit : props.onGenerateStage1Apparel}
            >
              {props.generatingStage1
                ? t("studio.apparel.generatingBtn")
                : t(isOutfit ? "studio.outfit.generateBtn" : "studio.apparel.generateBtn")}
            </button>
          </div>
        </footer>
      )}
    </aside>
  );
}
