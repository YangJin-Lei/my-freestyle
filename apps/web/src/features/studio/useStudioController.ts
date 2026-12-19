import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  type ABMode,
  assetUrl,
  type CompareGarmentSpec,
  callCapability,
  createMotionPreview,
  estimateLook,
  estimateMotionPreview,
  estimatePreview,
  generateLook,
  generatePreview,
  getMotionJob,
  getPreferenceProfile,
  getPreviewStatus,
  type LookEstimate,
  type LookInput,
  type LookMode,
  listScenePresets,
  listWardrobeItems,
  type MotionEstimateOutput,
  type MotionMode,
  type MotionPresetId,
  messageOf,
  type OutfitItemLayout,
  type PosePresetId,
  type PreferenceReasonCode,
  type PreviewCandidateItem,
  type PreviewEstimate,
  type PreviewProportionPayload,
  type PreviewStatus,
  type ProfileView,
  recordPreference,
  type ScenePresetItem,
  type UserPreferenceProfile,
  uploadAsset,
  type WardrobeItem,
} from "../../api";
import { composeMirrorComposite } from "../../lib/composeImage";
import { trimAndKeyGarmentImage } from "../../lib/garmentTrim";
import { useI18n } from "../../lib/i18n";
import {
  DEFAULT_FULL_BODY_KEY,
  DEFAULT_PORTRAIT_KEY,
  getPhotoBlob,
  getPhotoCalibration,
  getPhotoCameraMeta,
  getSetting,
  type PhotoCameraMeta,
  savePhoto,
  savePhotoCalibration,
  savePhotoCameraMeta,
} from "../../lib/photoStore";
import {
  formatConfirmEstimateMessage,
  formatEstimateBadgeText,
  formatPreviewFailureMessage,
  saveGeneratedImage,
  uploadPhotoAsset,
} from "../../lib/preview";
import {
  type AnchorSourceMap,
  type BodyPhotoAnchors,
  calibrateGarmentProportion,
  clamp01,
  type ProportionResult,
} from "../../lib/proportion";
import {
  deleteStudioLook,
  deleteStudioOutputBatch,
  listStudioLooks,
  listStudioOutputBatches,
  type StudioDerivedPoseRecord,
  type StudioLookRecord,
  type StudioOutputBatchRecord,
  upsertStudioLook,
  upsertStudioOutputBatch,
} from "../../lib/studioStore";
import { usePhotoUrl } from "../../lib/useObjectUrl";
import { lookRoute, resolvedLookAnchor, singleStage } from "./look";
import {
  clampOffsetNorm,
  clampOverlayOpacity,
  clampOverlayScale,
  createOverlayLayer,
  exportVisualGuideBlob,
  resolveOverlayCutout,
  sortOverlayLayers,
} from "./overlay/overlayCompositor";
import type { OverlayDragPayload, StudioOverlayLayer } from "./overlay/overlayTypes";
import {
  applyWinnerToOutputBatch,
  buildStudioApparelPayload,
  buildStudioMotionCreatePayload,
  buildStudioOutfitPayload,
  type CompleteOutputBatchArgs,
  completeOutputBatch,
  computeStageTransitionKind,
  createRunningOutputBatch,
  evaluateMotionJobPoll,
  formatPreferenceSummaryLine,
  normalizePreviewCandidates,
  prependOutputBatch,
  resolveStageAfterPromoteCandidate,
} from "./studioPayloads";
import {
  DEFAULT_POSE,
  DEFAULT_STUDIO_SCENE_PRESETS,
  type StudioAccordionKey,
  type StudioAnchorState,
  type StudioApparelFormState,
  type StudioCompareGarmentForm,
  type StudioFraming,
  type StudioHotspotItem,
  type StudioMotionResult,
  type StudioStageTransition,
  type StudioStageView,
  type StudioTabId,
  type StudioToastState,
} from "./types";
import { type StudioHistorySnapshot, useStudioHistory } from "./useStudioHistory";

function toErrorInput(cause: unknown): Error | string {
  return cause instanceof Error ? cause : messageOf(cause);
}

export const DEFAULT_FULL_BODY_ANCHORS: BodyPhotoAnchors = {
  headTopY: 0.08,
  footBottomY: 0.92,
  shoulderLeftX: 0.34,
  shoulderRightX: 0.66,
};

export const DEFAULT_HALF_BODY_ANCHORS: BodyPhotoAnchors = {
  shoulderY: 0.22,
  hipY: 0.72,
  shoulderLeftX: 0.3,
  shoulderRightX: 0.7,
};

const INITIAL_APPAREL_FORM: StudioApparelFormState = {
  garmentRefRole: "garment",
  title: "",
  brand: "",
  selectedSize: "M",
  garmentLengthCm: 66,
  garmentShoulderCm: 45,
  garmentChestCm: 106,
  fitStyle: "",
  fabric: "",
};

const INITIAL_HISTORY: StudioHistorySnapshot = {
  tab: "apparel",
  stageView: "subject",
  framing: "full",
  showGuides: false,
  compareOriginal: false,
  selectedSize: INITIAL_APPAREL_FORM.selectedSize,
  garmentLengthCm: INITIAL_APPAREL_FORM.garmentLengthCm,
  garmentShoulderCm: INITIAL_APPAREL_FORM.garmentShoulderCm,
  garmentChestCm: INITIAL_APPAREL_FORM.garmentChestCm,
  sleeveLengthCm: INITIAL_APPAREL_FORM.sleeveLengthCm,
  fitStyle: INITIAL_APPAREL_FORM.fitStyle,
  fabric: INITIAL_APPAREL_FORM.fabric,
  selectedOutfitItemIds: [],
  activePosePreset: DEFAULT_POSE,
};

function defaultOutfitLayout(
  category: string,
  index: number,
  proportion?: ProportionResult,
): OutfitItemLayout {
  if ((category === "top" || category === "outerwear") && proportion) {
    return {
      centerX: clamp01(proportion.anchor.centerX),
      topY: clamp01(proportion.anchor.topY),
      widthRatio: proportion.overlayWidthRatio,
      heightRatio: proportion.overlayHeightRatio,
    };
  }
  if (category === "bottom") {
    const hipY = proportion?.estimatedHipY ?? 0.48;
    return { centerX: 0.5, topY: clamp01(hipY - 0.04), widthRatio: 0.34, heightRatio: 0.42 };
  }
  if (category === "shoes") {
    return { centerX: 0.5, topY: 0.84, widthRatio: 0.24, heightRatio: 0.14 };
  }
  const offset = (index % 3) * 0.08;
  return { centerX: 0.42 + offset, topY: 0.22 + offset, widthRatio: 0.24, heightRatio: 0.22 };
}

export function useStudioController() {
  const { locale, t, translateError } = useI18n();
  const [profile, setProfile] = useState<ProfileView>();
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>();
  const [wardrobeItems, setWardrobeItems] = useState<WardrobeItem[]>([]);
  const [wardrobeCategory, setWardrobeCategory] = useState("all");
  const [looks, setLooks] = useState<StudioLookRecord[]>([]);
  const [outputBatches, setOutputBatches] = useState<StudioOutputBatchRecord[]>([]);
  const [unreadOutputsCount, setUnreadOutputsCount] = useState(0);
  const [isOutputsOpen, setIsOutputsOpen] = useState(false);
  const [activeLightboxBatchId, setActiveLightboxBatchId] = useState<string>();
  const [activeLightboxFocusIndex, setActiveLightboxFocusIndex] = useState<number>();
  const [submittingWinner, setSubmittingWinner] = useState(false);
  const [preferenceProfile, setPreferenceProfile] = useState<UserPreferenceProfile>();
  const [scenePresets, setScenePresets] = useState<ScenePresetItem[]>([
    ...DEFAULT_STUDIO_SCENE_PRESETS,
  ]);
  const [scenesDir, setScenesDir] = useState("");
  const [selectedScenePresetId, setSelectedScenePresetId] = useState("keep_original");

  const [stage1CandidateCount, setStage1CandidateCount] = useState<1 | 2>(1);
  const [stage1ABMode, setStage1ABMode] = useState<ABMode>("same_spec");
  const [compareGarmentForm, setCompareGarmentForm] = useState<StudioCompareGarmentForm>({
    selectedSize: "L",
    garmentLengthCm: 69,
    garmentChestCm: 112,
  });
  const [poseCandidateCount, setPoseCandidateCount] = useState<1 | 2>(1);

  const [profileFullBodyId, setProfileFullBodyId] = useState<string>();
  const [profilePortraitId, setProfilePortraitId] = useState<string>();
  const [subjectPhotoId, setSubjectPhotoId] = useState<string>();
  const [subjectAssetId, setSubjectAssetId] = useState<string>();
  const activeSubject = useRef(subjectPhotoId);
  const [subjectDimensions, setSubjectDimensions] = useState<{ width: number; height: number }>();
  const [calFraming, setCalFraming] = useState<"full_body" | "half_body">("full_body");
  const [anchors, setAnchors] = useState<BodyPhotoAnchors>(DEFAULT_FULL_BODY_ANCHORS);
  const [hasStoredCalibration, setHasStoredCalibration] = useState(false);
  const [cameraMeta, setCameraMeta] = useState<PhotoCameraMeta>({});
  const [calibrationOpen, setCalibrationOpen] = useState(false);

  const [activeTab, setActiveTab] = useState<StudioTabId>("apparel");
  const [stageView, setStageView] = useState<StudioStageView>("subject");
  const [framing, setFraming] = useState<StudioFraming>("full");
  const [showGuides, setShowGuides] = useState(false);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [blendWhiteBackdrop, setBlendWhiteBackdrop] = useState(true);
  const [trimmedStageUrl, setTrimmedStageUrl] = useState<string>();
  const [whiteCornerBackdrop, setWhiteCornerBackdrop] = useState(false);
  const [overlayLayers, setOverlayLayers] = useState<StudioOverlayLayer[]>([]);
  const [activeOverlayLayerId, setActiveOverlayLayerId] = useState<string>();
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [lockHemWithOverlay, setLockHemWithOverlay] = useState(true);
  const [openAccordion, setOpenAccordion] = useState<StudioAccordionKey | null>("piece");
  const [forceRefresh, setForceRefresh] = useState(false);

  const [apparelForm, setApparelForm] = useState<StudioApparelFormState>(INITIAL_APPAREL_FORM);
  const [selectedOutfitItems, setSelectedOutfitItems] = useState<WardrobeItem[]>([]);

  const [anchor, setAnchor] = useState<StudioAnchorState>();
  const [derivedPoses, setDerivedPoses] = useState<
    Partial<Record<PosePresetId, StudioDerivedPoseRecord>>
  >({});
  const [activePosePreset, setActivePosePreset] = useState<PosePresetId>(DEFAULT_POSE);
  const manualPose = useRef<PosePresetId>(DEFAULT_POSE);
  const freestyle = activePosePreset === "ai_freestyle";
  const [customPoseNote, setCustomPoseNote] = useState("");
  const [poseQuality, setPoseQuality] = useState<"low" | "medium" | "high">("medium");

  const [motionMode, setMotionMode] = useState<MotionMode>("single_image_motion");
  const [motionPreset, setMotionPreset] = useState<MotionPresetId>("subtle_breeze");
  const [motionDurationSec, setMotionDurationSec] = useState<3 | 5>(3);
  const [motionStartAssetId, setMotionStartAssetId] = useState("");
  const [motionEndAssetId, setMotionEndAssetId] = useState("");
  const [customMotionNote, setCustomMotionNote] = useState("");
  const [motionEstimate, setMotionEstimate] = useState<MotionEstimateOutput>();
  const [motionResult, setMotionResult] = useState<StudioMotionResult>({ status: "idle" });

  const [stage1Estimate, setStage1Estimate] = useState<PreviewEstimate>();
  const [poseEstimate, setPoseEstimate] = useState<LookEstimate>();
  const [lookMode, setLookMode] = useState<LookMode>("auto_pipeline");
  const [pendingChain, setPendingChain] = useState(false);
  const [estimatingStage1, setEstimatingStage1] = useState(false);
  const [generatingStage1, setGeneratingStage1] = useState(false);
  const [estimatingPose, setEstimatingPose] = useState(false);
  const [derivingPose, setDerivingPose] = useState(false);
  const [estimatingMotion, setEstimatingMotion] = useState(false);
  const [creatingMotion, setCreatingMotion] = useState(false);
  const [savingLook, setSavingLook] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [toast, setToast] = useState<StudioToastState>();

  const [wipeToken, setWipeToken] = useState(0);
  const [previousWipeUrl, setPreviousWipeUrl] = useState<string>();
  const [stageTransition, setStageTransition] = useState<StudioStageTransition>("none");

  const subjectUrl = usePhotoUrl(subjectPhotoId);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const motionPollTimerRef = useRef<number | undefined>(undefined);
  const outputBatchesRef = useRef<StudioOutputBatchRecord[]>([]);
  const history = useStudioHistory(INITIAL_HISTORY);

  useEffect(() => {
    outputBatchesRef.current = outputBatches;
  }, [outputBatches]);

  const clearMotionPolling = useCallback(() => {
    if (motionPollTimerRef.current !== undefined) {
      window.clearInterval(motionPollTimerRef.current);
      motionPollTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => () => clearMotionPolling(), [clearMotionPolling]);

  const notify = useCallback(
    (
      text: string,
      isError = false,
      action?: { readonly label: string; readonly onClick: () => void },
    ) => {
      setToast({
        text,
        isError,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => setToast(undefined), action ? 5200 : 3400);
    },
    [],
  );

  const [pinnedStage, setPinnedStage] = useState<{
    url: string;
    proportion?: PreviewProportionPayload;
  }>();
  const rawViewUrl = useMemo(() => {
    if (pinnedStage) return pinnedStage.url;
    if (stageView === "motion") {
      return motionResult.url ?? anchor?.url ?? subjectUrl;
    }
    if (stageView === "subject") return subjectUrl;
    if (stageView === "anchor") return anchor?.url ?? subjectUrl;
    const derived = derivedPoses[stageView];
    return derived ? assetUrl(derived.assetId) : (anchor?.url ?? subjectUrl);
  }, [pinnedStage, stageView, motionResult.url, subjectUrl, anchor, derivedPoses]);

  const isVideoView =
    stageView === "motion" &&
    Boolean(
      motionResult.url &&
        (motionResult.mime?.startsWith("video/") || /\.mp4$|\.webm$/i.test(motionResult.url)),
    );

  // Intelligent white-background softening for studio integration (never breaks videos or non-white shots)
  useEffect(() => {
    if (!blendWhiteBackdrop || !rawViewUrl || isVideoView || compareOriginal) {
      setTrimmedStageUrl(undefined);
      setWhiteCornerBackdrop(false);
      return;
    }
    let cancelled = false;
    let createdUrl: string | undefined;

    const inspectCorners = async (src: string): Promise<boolean> => {
      if (typeof document === "undefined") return false;
      try {
        const img = new Image();
        img.crossOrigin = "anonymous";
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("img_load_failed"));
          img.src = src;
        });
        const canvas = document.createElement("canvas");
        canvas.width = 16;
        canvas.height = 16;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return false;
        ctx.drawImage(img, 0, 0, 16, 16);
        const { data } = ctx.getImageData(0, 0, 16, 16);
        const corners = [0, 15, 15 * 16, 15 * 16 + 15];
        let brightCorners = 0;
        for (const p of corners) {
          const i = p * 4;
          const lum =
            0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
          const alpha = data[i + 3] ?? 255;
          if (alpha > 240 && lum >= 242) brightCorners += 1;
        }
        return brightCorners >= 3;
      } catch {
        return false;
      }
    };

    void Promise.all([
      trimAndKeyGarmentImage(rawViewUrl, { preserveFrame: true }),
      inspectCorners(rawViewUrl),
    ])
      .then(([res, hasWhiteCorners]) => {
        const isNewBlob = Boolean(res && res !== rawViewUrl && res.startsWith("blob:"));
        if (cancelled) {
          if (isNewBlob && res) {
            URL.revokeObjectURL(res);
          }
          return;
        }
        if (isNewBlob && res) {
          createdUrl = res;
          setTrimmedStageUrl(res);
          setWhiteCornerBackdrop(false);
        } else {
          setTrimmedStageUrl(undefined);
          setWhiteCornerBackdrop(hasWhiteCorners);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTrimmedStageUrl(undefined);
          setWhiteCornerBackdrop(false);
        }
      });
    return () => {
      cancelled = true;
      if (createdUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [blendWhiteBackdrop, rawViewUrl, isVideoView, compareOriginal]);

  const currentViewUrl =
    compareOriginal && subjectUrl ? subjectUrl : (trimmedStageUrl ?? rawViewUrl);
  const shouldMultiplyBlend =
    blendWhiteBackdrop &&
    !compareOriginal &&
    !isVideoView &&
    !trimmedStageUrl &&
    whiteCornerBackdrop;

  const switchStageView = useCallback(
    (nextView: StudioStageView) => {
      setPinnedStage(undefined);
      if (nextView === stageView) return;
      const transition = computeStageTransitionKind(stageView, nextView);
      if (transition === "wipe" && (trimmedStageUrl ?? rawViewUrl)) {
        setPreviousWipeUrl(trimmedStageUrl ?? rawViewUrl);
        setWipeToken((token) => token + 1);
      }
      setStageTransition(transition);
      setStageView(nextView);
      setCompareOriginal(false);
    },
    [stageView, trimmedStageUrl, rawViewUrl],
  );

  // Sync default Motion start / end assets when anchor or 45° pose arrives
  useEffect(() => {
    if (anchor && !motionStartAssetId) {
      setMotionStartAssetId(anchor.assetId);
    }
  }, [anchor, motionStartAssetId]);

  useEffect(() => {
    const turnPose = derivedPoses.three_quarter_turn;
    if (turnPose && !motionEndAssetId) {
      setMotionEndAssetId(turnPose.assetId);
    }
  }, [derivedPoses.three_quarter_turn, motionEndAssetId]);

  // Initial workspace bootstrap
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      callCapability<ProfileView>("profile.get", {}).catch(() => undefined),
      getPreviewStatus().catch(() => undefined),
      listWardrobeItems({ limit: 80 }).catch(() => ({ items: [] as WardrobeItem[] })),
      listStudioLooks().catch(() => [] as StudioLookRecord[]),
      listStudioOutputBatches().catch(() => [] as StudioOutputBatchRecord[]),
      listScenePresets().catch(() => undefined),
      getPreferenceProfile().catch(() => undefined),
      getSetting(DEFAULT_FULL_BODY_KEY).catch(() => undefined),
      getSetting(DEFAULT_PORTRAIT_KEY).catch(() => undefined),
    ]).then(
      ([
        prof,
        status,
        wardrobe,
        savedLooks,
        savedBatches,
        scenes,
        prefProfile,
        fullId,
        portraitId,
      ]) => {
        if (cancelled) return;
        if (prof) setProfile(prof);
        if (status) setPreviewStatus(status);
        setWardrobeItems([...wardrobe.items]);
        setLooks([...savedLooks]);
        outputBatchesRef.current = [...savedBatches];
        setOutputBatches([...savedBatches]);
        if (prefProfile) setPreferenceProfile(prefProfile);
        if (scenes && scenes.presets.length > 0) {
          setScenePresets([...scenes.presets]);
          setScenesDir(scenes.scenesDir);
          const firstScene = scenes.presets[0];
          if (firstScene) setSelectedScenePresetId(firstScene.id);
        }
        setProfileFullBodyId(fullId);
        setProfilePortraitId(portraitId);
        const preferred = fullId ?? portraitId;
        if (preferred) {
          setSubjectPhotoId(preferred);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Load photo dimensions, calibration anchors, and EXIF camera meta on subject change
  useEffect(() => {
    let cancelled = false;
    activeSubject.current = subjectPhotoId;
    setSubjectAssetId(undefined);
    if (!subjectPhotoId) {
      setSubjectDimensions(undefined);
      setCameraMeta({});
      setHasStoredCalibration(false);
      return;
    }
    void Promise.all([
      getPhotoBlob(subjectPhotoId),
      getPhotoCalibration(subjectPhotoId),
      getPhotoCameraMeta(subjectPhotoId),
    ]).then(async ([blob, storedCal, storedCamera]) => {
      if (cancelled) return;
      if (blob) {
        try {
          const bitmap = await createImageBitmap(blob);
          if (!cancelled) {
            setSubjectDimensions({ width: bitmap.width, height: bitmap.height });
          }
          bitmap.close();
        } catch {
          // Stage onLoad fallback
        }
      }
      if (storedCal) {
        setCalFraming(storedCal.framing);
        setAnchors(storedCal.anchors);
        setHasStoredCalibration(true);
      } else {
        setCalFraming("full_body");
        setAnchors(DEFAULT_FULL_BODY_ANCHORS);
        setHasStoredCalibration(false);
      }
      setCameraMeta(storedCamera ?? {});
    });
    return () => {
      cancelled = true;
    };
  }, [subjectPhotoId]);

  const effectiveOutfitUpper = useMemo(
    () =>
      selectedOutfitItems.find((item) => item.category === "top" || item.category === "outerwear"),
    [selectedOutfitItems],
  );

  const activeCalibrationMetrics = useMemo(() => {
    if (activeTab === "outfit" && effectiveOutfitUpper) {
      return {
        garmentLengthCm: effectiveOutfitUpper.measurements.lengthCm ?? 66,
        garmentShoulderCm: effectiveOutfitUpper.measurements.shoulderWidthCm ?? 45,
        garmentChestCm: effectiveOutfitUpper.measurements.chestCm ?? 106,
        sleeveLengthCm: effectiveOutfitUpper.measurements.sleeveLengthCm,
      };
    }
    return {
      garmentLengthCm: apparelForm.garmentLengthCm,
      garmentShoulderCm: apparelForm.garmentShoulderCm,
      garmentChestCm: apparelForm.garmentChestCm,
      sleeveLengthCm: apparelForm.sleeveLengthCm,
    };
  }, [activeTab, effectiveOutfitUpper, apparelForm]);

  const proportion = useMemo(() => {
    const heightCm = profile?.body?.heightCm ?? 170;
    const width = subjectDimensions?.width ?? 900;
    const height = subjectDimensions?.height ?? 1200;
    const anchorSources: AnchorSourceMap = hasStoredCalibration
      ? {
          headTopY: calFraming === "full_body" ? "measured" : undefined,
          footBottomY: calFraming === "full_body" ? "measured" : "default",
          shoulderY: calFraming === "half_body" ? "measured" : undefined,
          hipY: calFraming === "half_body" ? "measured" : undefined,
        }
      : {
          headTopY: "default",
          footBottomY: "default",
        };
    try {
      return calibrateGarmentProportion({
        photo: { imageWidth: width, imageHeight: height },
        photoMode: calFraming,
        anchors,
        anchorSources,
        body: {
          heightCm,
          shoulderCm: profile?.body?.shoulderWidthCm,
          chestCm: profile?.body?.chestCm,
          waistCm: profile?.body?.waistCm,
        },
        garment: activeCalibrationMetrics,
        camera: {
          focalLength35mm: cameraMeta.exif?.focalLength35mm,
          distancePreset: cameraMeta.distancePreset,
          distanceCm: cameraMeta.manualDistanceCm,
          distanceSemantics: cameraMeta.isMirrorSelfie ? "subject_to_mirror" : "optical_path",
          isMirrorSelfie: cameraMeta.isMirrorSelfie,
        },
      });
    } catch {
      return undefined;
    }
  }, [
    profile,
    subjectDimensions,
    hasStoredCalibration,
    calFraming,
    anchors,
    activeCalibrationMetrics,
    cameraMeta,
  ]);

  const proportionPayload: PreviewProportionPayload | undefined = useMemo(() => {
    if (!proportion) return undefined;
    return {
      ...proportion,
      garmentLengthCm: activeCalibrationMetrics.garmentLengthCm,
      ...(activeCalibrationMetrics.sleeveLengthCm !== undefined
        ? { sleeveLengthCm: activeCalibrationMetrics.sleeveLengthCm }
        : {}),
    };
  }, [proportion, activeCalibrationMetrics]);

  // Keep stage 1 estimate reactive when switching between 1x and A/B 2x modes
  useEffect(() => {
    if (!previewStatus?.configured) return;
    if (activeTab !== "apparel" && activeTab !== "outfit") return;
    let cancelled = false;
    const referenceImageCount =
      activeTab === "outfit"
        ? Math.max(1, 2 + selectedOutfitItems.filter((item) => Boolean(item.assetId)).length)
        : apparelForm.garmentAssetId || apparelForm.garmentPhotoId
          ? lockHemWithOverlay
            ? 3
            : 2
          : 1;
    void estimatePreview({
      scene: activeTab === "outfit" ? "outfit" : "apparel",
      referenceImageCount,
      width: subjectDimensions?.width,
      height: subjectDimensions?.height,
      forceRefresh,
      candidateCount: stage1CandidateCount,
      ...(stage1CandidateCount === 2
        ? { abMode: activeTab === "apparel" ? stage1ABMode : "same_spec" }
        : {}),
    })
      .then((next) => {
        if (!cancelled) setStage1Estimate(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    previewStatus?.configured,
    activeTab,
    lockHemWithOverlay,
    subjectDimensions?.width,
    subjectDimensions?.height,
    apparelForm.garmentAssetId,
    apparelForm.garmentPhotoId,
    selectedOutfitItems,
    forceRefresh,
    stage1CandidateCount,
    stage1ABMode,
  ]);

  const hotspots = useMemo<readonly StudioHotspotItem[]>(() => {
    if (!subjectPhotoId || !proportion) return [];
    const upperSummary =
      activeTab === "outfit" && effectiveOutfitUpper
        ? `${effectiveOutfitUpper.title} · ${activeCalibrationMetrics.garmentLengthCm}cm`
        : `${apparelForm.title.trim() || t("studio.toast.defaultPieceTitle")}${apparelForm.selectedSize ? ` · ${apparelForm.selectedSize}` : ""} · ${apparelForm.garmentLengthCm}cm`;
    return [
      {
        id: "upper",
        xPct: clamp01(proportion.anchor.centerX + 0.04) * 100,
        yPct: clamp01(proportion.anchor.topY + 0.09) * 100,
        title: t("studio.stage.hotspotUpperTitle"),
        summary: upperSummary,
        detail: t("studio.stage.hotspotUpperDetail", {
          shoulder: activeCalibrationMetrics.garmentShoulderCm,
          chest: activeCalibrationMetrics.garmentChestCm,
        }),
        accordionTarget: "piece",
      },
      {
        id: "hem",
        xPct: clamp01(proportion.anchor.centerX - 0.02) * 100,
        yPct: clamp01(proportion.anchor.bottomY) * 100,
        title: t("studio.stage.hotspotHemTitle"),
        summary: `${proportion.hemZone ?? "calibrated"}`,
        detail: proportion.hemPlacementDescription,
        accordionTarget: "physics",
      },
      {
        id: "lower",
        xPct: clamp01(proportion.anchor.centerX - 0.06) * 100,
        yPct: clamp01(Math.max(proportion.anchor.bottomY + 0.12, 0.58)) * 100,
        title: t("studio.stage.hotspotLowerTitle"),
        summary: t("studio.stage.hotspotLowerSummary"),
        detail: t("studio.stage.hotspotLowerDetail"),
        accordionTarget: "advice",
      },
    ];
  }, [
    subjectPhotoId,
    proportion,
    activeTab,
    effectiveOutfitUpper,
    activeCalibrationMetrics,
    apparelForm,
    t,
  ]);

  const captureSnapshot = useCallback(
    (overrides?: Partial<StudioHistorySnapshot>): StudioHistorySnapshot => ({
      tab: overrides?.tab ?? activeTab,
      stageView: overrides?.stageView ?? stageView,
      framing: overrides?.framing ?? framing,
      showGuides: overrides?.showGuides ?? showGuides,
      compareOriginal: overrides?.compareOriginal ?? compareOriginal,
      selectedSize: overrides?.selectedSize ?? apparelForm.selectedSize,
      garmentLengthCm: overrides?.garmentLengthCm ?? apparelForm.garmentLengthCm,
      garmentShoulderCm: overrides?.garmentShoulderCm ?? apparelForm.garmentShoulderCm,
      garmentChestCm: overrides?.garmentChestCm ?? apparelForm.garmentChestCm,
      sleeveLengthCm: overrides?.sleeveLengthCm ?? apparelForm.sleeveLengthCm,
      fitStyle: overrides?.fitStyle ?? apparelForm.fitStyle,
      fabric: overrides?.fabric ?? apparelForm.fabric,
      selectedOutfitItemIds:
        overrides?.selectedOutfitItemIds ?? selectedOutfitItems.map((item) => item.id),
      activePosePreset: overrides?.activePosePreset ?? activePosePreset,
    }),
    [
      activeTab,
      stageView,
      framing,
      showGuides,
      compareOriginal,
      apparelForm,
      selectedOutfitItems,
      activePosePreset,
    ],
  );

  const applyHistorySnapshot = useCallback(
    (snapshot: StudioHistorySnapshot) => {
      setActiveTab(snapshot.tab);
      if (snapshot.stageView !== stageView) {
        switchStageView(snapshot.stageView);
      }
      setFraming(snapshot.framing);
      setShowGuides(snapshot.showGuides);
      setCompareOriginal(snapshot.compareOriginal);
      setActivePosePreset(snapshot.activePosePreset);
      setApparelForm((prev) => ({
        ...prev,
        selectedSize: snapshot.selectedSize,
        garmentLengthCm: snapshot.garmentLengthCm,
        garmentShoulderCm: snapshot.garmentShoulderCm,
        garmentChestCm: snapshot.garmentChestCm,
        sleeveLengthCm: snapshot.sleeveLengthCm,
        fitStyle: snapshot.fitStyle,
        fabric: snapshot.fabric,
      }));
      const itemMap = new Map(wardrobeItems.map((item) => [item.id, item]));
      setSelectedOutfitItems(
        snapshot.selectedOutfitItemIds
          .map((id) => itemMap.get(id))
          .filter((item): item is WardrobeItem => Boolean(item)),
      );
    },
    [stageView, switchStageView, wardrobeItems],
  );

  const handleUndo = useCallback(() => {
    const snap = history.undo();
    if (snap) {
      applyHistorySnapshot(snap);
      notify(t("studio.toast.undoDone"));
    }
  }, [history, applyHistorySnapshot, notify, t]);

  const handleRedo = useCallback(() => {
    const snap = history.redo();
    if (snap) {
      applyHistorySnapshot(snap);
      notify(t("studio.toast.redoDone"));
    }
  }, [history, applyHistorySnapshot, notify, t]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) {
        return;
      }
      if (event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo, handleRedo]);

  const handleUploadSubjectFile = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      notify(t("studio.toast.selectImageOnly"), true);
      return;
    }
    try {
      const id = await savePhoto(file, "upload");
      setSubjectPhotoId(id);
      switchStageView("subject");
      notify(t("studio.toast.subjectUploaded"));
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    }
  };

  const handleUploadGarmentFile = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      notify(t("studio.toast.selectImageOnly"), true);
      return;
    }
    try {
      const id = await savePhoto(file, "upload");
      setApparelForm((prev) => ({
        ...prev,
        garmentPhotoId: id,
        garmentAssetId: undefined,
        selectedWardrobeItemId: undefined,
      }));
      setStage1Estimate(undefined);
      notify(t("studio.toast.garmentLoaded"));
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    }
  };

  const ensureSubjectAsset = async () => {
    if (!subjectPhotoId) {
      throw new Error(t("studio.toast.needSubject"));
    }
    if (subjectAssetId) {
      return subjectAssetId;
    }
    const uploaded = await uploadPhotoAsset(subjectPhotoId);
    if (!uploaded) {
      throw new Error(t("studio.toast.subjectReadFailed"));
    }
    if (activeSubject.current !== subjectPhotoId) throw new Error(t("studio.toast.needSubject"));
    setSubjectAssetId(uploaded);
    return uploaded;
  };

  const insertRunningBatch = useCallback((batch: StudioOutputBatchRecord) => {
    const next = prependOutputBatch(outputBatchesRef.current, batch);
    outputBatchesRef.current = next;
    setOutputBatches(next);
    void upsertStudioOutputBatch(batch).catch(() => undefined);
  }, []);

  const finalizeOutputBatch = useCallback(
    (
      tempBatchId: string,
      resolution: CompleteOutputBatchArgs,
    ): StudioOutputBatchRecord | undefined => {
      const result = completeOutputBatch(outputBatchesRef.current, tempBatchId, resolution);
      outputBatchesRef.current = result.batches;
      setOutputBatches(result.batches);
      if (result.incrementUnread) {
        setUnreadOutputsCount((count) => count + 1);
      }
      if (result.updatedBatch) {
        if (result.updatedBatch.batchId !== tempBatchId) {
          void deleteStudioOutputBatch(tempBatchId).catch(() => undefined);
        }
        void upsertStudioOutputBatch(result.updatedBatch).catch(() => undefined);
      }
      return result.updatedBatch;
    },
    [],
  );

  const abortRunningBatch = useCallback((batchId: string) => {
    const next = outputBatchesRef.current.filter((item) => item.batchId !== batchId);
    outputBatchesRef.current = next;
    setOutputBatches(next);
    void deleteStudioOutputBatch(batchId).catch(() => undefined);
  }, []);

  const openOutputsGallery = useCallback(() => {
    setIsOutputsOpen(true);
    setUnreadOutputsCount(0);
  }, []);

  const closeOutputsGallery = useCallback(() => {
    setIsOutputsOpen(false);
  }, []);

  const openBatchLightbox = useCallback((batchId: string, initialFocusIndex?: number) => {
    setActiveLightboxBatchId(batchId);
    setActiveLightboxFocusIndex(initialFocusIndex);
    setIsOutputsOpen(true);
    setUnreadOutputsCount(0);
  }, []);

  const closeBatchLightbox = useCallback(() => {
    setActiveLightboxBatchId(undefined);
    setActiveLightboxFocusIndex(undefined);
  }, []);

  const deleteOutputBatch = useCallback(
    async (batchId: string) => {
      const next = outputBatchesRef.current.filter((item) => item.batchId !== batchId);
      outputBatchesRef.current = next;
      setOutputBatches(next);
      if (activeLightboxBatchId === batchId) {
        setActiveLightboxBatchId(undefined);
        setActiveLightboxFocusIndex(undefined);
      }
      await deleteStudioOutputBatch(batchId).catch(() => undefined);
      notify(t("studio.toast.batchDeleted"));
    },
    [activeLightboxBatchId, notify, t],
  );

  const promoteCandidateToAnchor = useCallback(
    (batchId: string, candidate: PreviewCandidateItem) => {
      const batch = outputBatchesRef.current.find((item) => item.batchId === batchId);
      if (!batch) {
        notify(t("studio.toast.batchMissing"), true);
        return;
      }
      const nextStage = resolveStageAfterPromoteCandidate(
        { stageView, anchor, derivedPoses },
        batch,
        candidate,
        proportionPayload,
      );
      if (batch.stage === "apparel" || batch.stage === "outfit") {
        setAnchor(nextStage.anchor);
        setDerivedPoses(nextStage.derivedPoses);
        setPoseEstimate(undefined);
        setMotionStartAssetId(candidate.assetId);
        setMotionEndAssetId("");
        switchStageView("anchor");
        history.push(captureSnapshot({ stageView: "anchor" }));
        notify(t("studio.toast.anchorPromoted"));
      } else if (batch.stage === "pose" && batch.meta.posePreset) {
        setDerivedPoses(nextStage.derivedPoses);
        switchStageView(nextStage.stageView);
        history.push(
          captureSnapshot({
            stageView: nextStage.stageView,
            activePosePreset: batch.meta.posePreset,
          }),
        );
        notify(t("studio.toast.posePromoted"));
      } else if (batch.stage === "motion") {
        setMotionResult({
          status: "succeeded",
          jobId: batch.meta.jobId,
          assetId: candidate.assetId,
          url: candidate.url || assetUrl(candidate.assetId),
          mime: candidate.mime ?? batch.meta.mime,
        });
        switchStageView("motion");
        notify(t("studio.toast.motionPromoted"));
      }
    },
    [
      anchor,
      captureSnapshot,
      derivedPoses,
      history,
      notify,
      proportionPayload,
      stageView,
      switchStageView,
      t,
    ],
  );

  const selectABWinner = useCallback(
    async (
      batchId: string,
      candidate: PreviewCandidateItem,
      reasons: readonly PreferenceReasonCode[],
    ) => {
      const result = applyWinnerToOutputBatch(
        outputBatchesRef.current,
        batchId,
        candidate.assetId,
        reasons,
      );
      outputBatchesRef.current = result.batches;
      setOutputBatches(result.batches);
      if (!result.updatedBatch) {
        return;
      }
      setSubmittingWinner(true);
      try {
        await upsertStudioOutputBatch(result.updatedBatch).catch(() => undefined);
        const loser = result.updatedBatch.candidates.find(
          (item) => item.assetId !== candidate.assetId,
        );
        notify(t("studio.toast.winnerRecorded"));
        try {
          const winnerSpec = candidate.garment ?? result.updatedBatch.meta.garmentSpec;
          const stageForPreference: "apparel" | "outfit" | "pose" =
            result.updatedBatch.stage === "motion" ? "pose" : result.updatedBatch.stage;
          const objectiveScores = candidate.objectiveScore
            ? {
                overall: candidate.objectiveScore.overall,
                backgroundStability: candidate.objectiveScore.backgroundStability,
                faceStability: candidate.objectiveScore.faceStability,
              }
            : undefined;
          const res = await recordPreference({
            batchId: result.updatedBatch.batchId,
            stage: stageForPreference,
            category: result.updatedBatch.meta.category ?? "top",
            winnerAssetId: candidate.assetId,
            winnerVariantIndex: candidate.variantIndex,
            loserAssetId: loser?.assetId,
            reasons: [...reasons],
            ...(winnerSpec?.fit ? { fit: winnerSpec.fit } : {}),
            ...(winnerSpec?.selectedSize ? { selectedSize: winnerSpec.selectedSize } : {}),
            ...(winnerSpec?.garmentLengthCm !== undefined
              ? { garmentLengthCm: winnerSpec.garmentLengthCm }
              : {}),
            ...(winnerSpec?.garmentChestCm !== undefined
              ? { garmentChestCm: winnerSpec.garmentChestCm }
              : {}),
            ...(objectiveScores ? { objectiveScores } : {}),
          });
          if (res.profile) {
            setPreferenceProfile(res.profile);
          }
          const refreshed = await getPreferenceProfile().catch(() => undefined);
          if (refreshed) {
            setPreferenceProfile(refreshed);
          }
        } catch {
          // Local winner selection is persisted; preference sync failure is non-blocking.
        }
      } finally {
        setSubmittingWinner(false);
      }
    },
    [notify, t],
  );

  const preferenceSummaryLine = useMemo(
    () => formatPreferenceSummaryLine(preferenceProfile, locale),
    [preferenceProfile, locale],
  );

  const applyOverlaySource = useCallback(
    (source: {
      readonly itemId?: string;
      readonly name: string;
      readonly category: string;
      readonly rawSrc: string;
    }) => {
      if (!source.rawSrc) {
        notify(t("studio.overlay.noImageToast"), true);
        return;
      }
      setOverlayVisible(true);
      setCompareOriginal(false);
      switchStageView("subject");

      const targetId =
        overlayLayers.find((layer) => layer.rawSrc === source.rawSrc)?.id ?? crypto.randomUUID();
      setOverlayLayers((prev) => {
        if (prev.some((layer) => layer.rawSrc === source.rawSrc)) {
          return prev.map((layer) =>
            layer.rawSrc === source.rawSrc ? { ...layer, visible: true } : layer,
          );
        }
        return [...prev, createOverlayLayer({ ...source, id: targetId }, prev)];
      });
      setActiveOverlayLayerId(targetId);

      void resolveOverlayCutout(source.rawSrc).then((cutout) => {
        if (!cutout) return;
        setOverlayLayers((prev) =>
          prev.map((layer) => (layer.rawSrc === source.rawSrc ? { ...layer, ...cutout } : layer)),
        );
      });
      notify(t("studio.overlay.appliedToast"));
    },
    [notify, overlayLayers, switchStageView, t],
  );

  const handleApplyPayloadToOverlay = useCallback(
    (payload: OverlayDragPayload) => {
      applyOverlaySource({
        itemId: payload.itemId,
        name: payload.name,
        category: payload.category,
        rawSrc: payload.rawSrc,
      });
      if (payload.category === "top" || payload.category === "outerwear") {
        const wardrobeAssetId = wardrobeItems.find((item) => item.id === payload.itemId)?.assetId;
        setApparelForm((prev) => ({
          ...prev,
          ...(payload.itemId
            ? {
                selectedWardrobeItemId: payload.itemId,
                garmentPhotoId: undefined,
                garmentAssetId: wardrobeAssetId,
              }
            : {}),
          garmentRefRole: "garment",
          title: payload.name || prev.title,
          brand: payload.brand ?? prev.brand,
          selectedSize: payload.selectedSize ?? prev.selectedSize,
          garmentLengthCm: payload.garmentLengthCm ?? prev.garmentLengthCm,
          garmentShoulderCm: payload.garmentShoulderCm ?? prev.garmentShoulderCm,
          garmentChestCm: payload.garmentChestCm ?? prev.garmentChestCm,
          sleeveLengthCm: payload.sleeveLengthCm ?? prev.sleeveLengthCm,
        }));
        setStage1Estimate(undefined);
      }
    },
    [applyOverlaySource, wardrobeItems],
  );

  const handleDropFileOnStage = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        notify(t("studio.toast.selectImageOnly"), true);
        return;
      }
      try {
        const photoId = await savePhoto(file, "upload");
        const blob = await getPhotoBlob(photoId);
        const rawSrc = blob ? URL.createObjectURL(blob) : URL.createObjectURL(file);
        const title = file.name.replace(/\.[^.]+$/, "") || t("studio.toast.defaultPieceTitle");
        setApparelForm((prev) => ({
          ...prev,
          garmentPhotoId: photoId,
          garmentAssetId: undefined,
          selectedWardrobeItemId: undefined,
          garmentRefRole: "garment",
          title,
        }));
        setStage1Estimate(undefined);
        applyOverlaySource({
          name: title,
          category: "top",
          rawSrc,
        });
      } catch (cause) {
        notify(translateError(toErrorInput(cause)), true);
      }
    },
    [applyOverlaySource, notify, t, translateError],
  );

  const handleApplyWardrobeItemToOverlay = useCallback(
    (item: WardrobeItem) => {
      if (!item.assetId) {
        notify(t("studio.overlay.noImageToast"), true);
        return;
      }
      handleApplyPayloadToOverlay({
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
      });
      if (item.category === "top" || item.category === "outerwear") {
        setApparelForm((prev) => ({
          ...prev,
          garmentAssetId: item.assetId,
        }));
      }
    },
    [handleApplyPayloadToOverlay, notify, t],
  );

  const updateOverlayLayer = useCallback(
    (
      id: string,
      patch: Partial<
        Pick<StudioOverlayLayer, "offsetXNorm" | "offsetYNorm" | "scaleX" | "scaleY" | "opacity">
      >,
    ) => {
      setOverlayLayers((prev) =>
        prev.map((layer) =>
          layer.id === id
            ? {
                ...layer,
                ...(patch.offsetXNorm !== undefined
                  ? { offsetXNorm: clampOffsetNorm(patch.offsetXNorm) }
                  : {}),
                ...(patch.offsetYNorm !== undefined
                  ? { offsetYNorm: clampOffsetNorm(patch.offsetYNorm) }
                  : {}),
                ...(patch.scaleX !== undefined ? { scaleX: clampOverlayScale(patch.scaleX) } : {}),
                ...(patch.scaleY !== undefined ? { scaleY: clampOverlayScale(patch.scaleY) } : {}),
                ...(patch.opacity !== undefined
                  ? { opacity: clampOverlayOpacity(patch.opacity) }
                  : {}),
              }
            : layer,
        ),
      );
    },
    [],
  );

  const resetOverlayLayer = useCallback((id: string) => {
    setOverlayLayers((prev) =>
      prev.map((layer) =>
        layer.id === id
          ? { ...layer, offsetXNorm: 0, offsetYNorm: 0, scaleX: 1, scaleY: 1, opacity: 0.94 }
          : layer,
      ),
    );
  }, []);

  const stepOverlayZIndex = useCallback((id: string, direction: 1 | -1) => {
    setOverlayLayers((prev) => {
      const sorted = [...sortOverlayLayers(prev)];
      const idx = sorted.findIndex((item) => item.id === id);
      const swapIdx = idx + direction;
      if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) {
        return prev;
      }
      const current = sorted[idx];
      const other = sorted[swapIdx];
      if (!current || !other) return prev;
      return prev.map((layer) => {
        if (layer.id === current.id) {
          return {
            ...layer,
            zIndex: other.zIndex === current.zIndex ? current.zIndex + direction : other.zIndex,
          };
        }
        if (layer.id === other.id) {
          return { ...layer, zIndex: current.zIndex };
        }
        return layer;
      });
    });
  }, []);

  const removeOverlayLayer = useCallback((id: string) => {
    setOverlayLayers((prev) => prev.filter((layer) => layer.id !== id));
    setActiveOverlayLayerId((current) => (current === id ? undefined : current));
  }, []);

  const clearOverlayLayers = useCallback(() => {
    setOverlayLayers([]);
    setActiveOverlayLayerId(undefined);
  }, []);

  const prepareApparelStage1 = async (forLook = false) => {
    const resolvedSubject = await ensureSubjectAsset();
    let garmentAsset = apparelForm.garmentAssetId;
    if (!garmentAsset && apparelForm.garmentPhotoId) {
      garmentAsset = await uploadPhotoAsset(apparelForm.garmentPhotoId);
    }
    const visibleOverlays = overlayVisible ? overlayLayers.filter((layer) => layer.visible) : [];
    if (forLook && !garmentAsset && visibleOverlays.length) {
      const layer =
        visibleOverlays.find((item) => item.id === activeOverlayLayerId) ?? visibleOverlays[0];
      if (layer) {
        garmentAsset = wardrobeItems.find((item) => item.id === layer.itemId)?.assetId;
        if (!garmentAsset) {
          const src = new URL(layer.rawSrc, window.location.href);
          if (src.origin !== window.location.origin && !/^data:image\//i.test(layer.rawSrc))
            throw new Error(t("studio.toast.selectImageOnly"));
          const response = await fetch(src);
          const blob = await response.blob();
          if (!response.ok || !blob.type.startsWith("image/"))
            throw new Error(t("studio.toast.selectImageOnly"));
          garmentAsset = (await uploadAsset(blob, "studio-overlay.png")).id;
        }
      }
    }
    const visualGuideMode = !lockHemWithOverlay
      ? "off"
      : visibleOverlays.length > 0 && subjectUrl
        ? "client_composite"
        : "auto_server";

    let visualGuideAssetId: string | undefined;
    if (visualGuideMode === "client_composite" && subjectUrl) {
      const guideBlob = await exportVisualGuideBlob(
        subjectUrl,
        subjectDimensions,
        visibleOverlays,
        proportion,
      );
      const uploadedGuide = await uploadAsset(guideBlob, "studio-visual-guide.png");
      visualGuideAssetId = uploadedGuide.id;
    }

    const compareGarment: CompareGarmentSpec | undefined =
      stage1CandidateCount === 2 && stage1ABMode === "compare_spec"
        ? {
            selectedSize: compareGarmentForm.selectedSize.trim() || undefined,
            fit: compareGarmentForm.fitStyle || undefined,
            garmentLengthCm: compareGarmentForm.garmentLengthCm,
            garmentChestCm: compareGarmentForm.garmentChestCm,
            ...(compareGarmentForm.garmentShoulderCm !== undefined
              ? { garmentShoulderCm: compareGarmentForm.garmentShoulderCm }
              : {}),
            ...(compareGarmentForm.sleeveLengthCm !== undefined
              ? { sleeveLengthCm: compareGarmentForm.sleeveLengthCm }
              : {}),
          }
        : undefined;
    return buildStudioApparelPayload({
      subjectAssetId: resolvedSubject,
      garmentAssetId: garmentAsset,
      garmentRefRole: apparelForm.garmentRefRole,
      title: apparelForm.title,
      brand: apparelForm.brand,
      selectedSize: apparelForm.selectedSize,
      sizeSource: "manual",
      garmentLengthCm: apparelForm.garmentLengthCm,
      garmentShoulderCm: apparelForm.garmentShoulderCm,
      garmentChestCm: apparelForm.garmentChestCm,
      sleeveLengthCm: apparelForm.sleeveLengthCm,
      fitStyle: apparelForm.fitStyle,
      fabric: apparelForm.fabric,
      effectiveHeightCm: profile?.body?.heightCm ?? 170,
      proportion: proportionPayload,
      width: subjectDimensions?.width,
      height: subjectDimensions?.height,
      forceRefresh,
      visualGuideMode,
      visualGuideAssetId,
      candidateCount: stage1CandidateCount,
      abMode: stage1CandidateCount === 2 ? stage1ABMode : undefined,
      compareGarment,
    });
  };

  const handleEstimateStage1Apparel = async () => {
    setEstimatingStage1(true);
    try {
      const payload = await prepareApparelStage1();
      const next = await estimatePreview(payload);
      setStage1Estimate(next);
      if (next.error) {
        notify(formatPreviewFailureMessage(next.message, next.error, locale), true);
      }
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    } finally {
      setEstimatingStage1(false);
    }
  };

  const handleGenerateStage1Apparel = async () => {
    setGeneratingStage1(true);
    let tempBatchId: string | undefined;
    try {
      const payload = await prepareApparelStage1();
      const preflight = await estimatePreview(payload);
      setStage1Estimate(preflight);
      if (preflight.error) {
        notify(formatPreviewFailureMessage(preflight.message, preflight.error, locale), true);
        return;
      }
      const baseTitle = apparelForm.title.trim() || t("studio.toast.defaultPieceTitle");
      const garmentSummary = `${baseTitle} · ${apparelForm.garmentLengthCm}cm`;
      const selectedWardrobe = wardrobeItems.find(
        (item) => item.id === apparelForm.selectedWardrobeItemId,
      );
      tempBatchId = crypto.randomUUID();
      insertRunningBatch(
        createRunningOutputBatch({
          batchId: tempBatchId,
          stage: "apparel",
          title:
            stage1CandidateCount === 2
              ? `${baseTitle}${t("studio.toast.abTitleSuffix")}`
              : baseTitle,
          anchorProportion: proportionPayload,
          meta: {
            scene: "apparel",
            abMode: stage1CandidateCount === 2 ? stage1ABMode : undefined,
            candidateCount: stage1CandidateCount,
            category: selectedWardrobe?.category ?? "top",
            subjectPhotoId,
            subjectAssetId: payload.subjectAssetId,
            garmentSummary,
            garmentSpec: payload.garment,
            compareGarment: payload.compareGarment,
          },
        }),
      );

      const refCount =
        1 + (payload.referenceAssetIds?.length ?? 0) + (payload.visualGuideAssetId ? 1 : 0);
      const confirmMessage = formatConfirmEstimateMessage(
        preflight,
        forceRefresh,
        refCount,
        locale,
      );
      const res = await generatePreview(payload, { confirmMessage });
      if (res.status === "succeeded") {
        const candidates = normalizePreviewCandidates(res);
        const updated = finalizeOutputBatch(tempBatchId, {
          resolvedBatchId: res.batchId,
          status: "succeeded",
          candidates,
          recommendedVariantIndex: res.recommendedVariantIndex,
          evaluatorStatus: res.evaluatorStatus,
          anchorProportion: proportionPayload,
          metaPatch: {
            providerLabel: res.label ?? res.provider,
            cached: res.cached,
          },
        });
        const targetBatchId = updated?.batchId ?? res.batchId ?? tempBatchId;
        const primaryUrl = res.url ?? candidates[0]?.url;
        if (primaryUrl) {
          void saveGeneratedImage(primaryUrl).catch(() => undefined);
        }
        const toastText =
          candidates.length >= 2
            ? t("studio.toast.abReady")
            : !anchor
              ? t("studio.toast.stage1NoAnchor")
              : res.cached
                ? t("studio.toast.stage1Cached")
                : t("studio.toast.stage1Saved");
        notify(toastText, false, {
          label: t("studio.toast.viewNow"),
          onClick: () => openBatchLightbox(targetBatchId),
        });
      } else if (res.status === "failed") {
        const errText = formatPreviewFailureMessage(res.message, res.error, locale);
        finalizeOutputBatch(tempBatchId, {
          status: "failed",
          metaPatch: { errorMessage: errText },
        });
        notify(errText, true);
      } else {
        const msg = translateError(res.message);
        finalizeOutputBatch(tempBatchId, {
          status: "unavailable",
          metaPatch: { errorMessage: msg },
        });
        notify(msg, true);
      }
    } catch (cause) {
      const rawMsg = messageOf(cause);
      const displayMsg = translateError(toErrorInput(cause));
      if (tempBatchId) {
        if (rawMsg === "已取消生成") {
          abortRunningBatch(tempBatchId);
        } else {
          finalizeOutputBatch(tempBatchId, {
            status: "failed",
            metaPatch: { errorMessage: displayMsg },
          });
        }
      }
      notify(displayMsg, true);
    } finally {
      setGeneratingStage1(false);
    }
  };

  const prepareOutfitStage1 = async () => {
    if (!subjectPhotoId) {
      throw new Error(t("studio.toast.needSubject"));
    }
    if (selectedOutfitItems.length === 0) {
      throw new Error(t("studio.toast.needOutfit"));
    }
    const resolvedSubject = await ensureSubjectAsset();
    const layers = selectedOutfitItems.map((item, idx) => ({
      item,
      layout: defaultOutfitLayout(item.category, idx, proportion),
    }));
    const compositeBlob = await composeMirrorComposite({
      backgroundPhotoId: subjectPhotoId,
      targetWidth: subjectDimensions?.width,
      targetHeight: subjectDimensions?.height,
      layers: layers.map(({ item, layout }) => ({
        assetId: item.assetId,
        label: item.title,
        centerX: layout.centerX,
        topY: layout.topY,
        widthRatio: layout.widthRatio,
        heightRatio: layout.heightRatio,
      })),
    });
    const compositeAsset = await uploadAsset(compositeBlob, "studio-composite.jpg");
    return buildStudioOutfitPayload({
      subjectAssetId: resolvedSubject,
      compositeAssetId: compositeAsset.id,
      layers,
      effectiveHeightCm: profile?.body?.heightCm ?? 170,
      proportion: proportionPayload,
      width: subjectDimensions?.width,
      height: subjectDimensions?.height,
      forceRefresh,
      candidateCount: stage1CandidateCount,
      abMode: stage1CandidateCount === 2 ? "same_spec" : undefined,
    });
  };

  const handleEstimateStage1Outfit = async () => {
    setEstimatingStage1(true);
    try {
      const payload = await prepareOutfitStage1();
      const next = await estimatePreview(payload);
      setStage1Estimate(next);
      if (next.error) {
        notify(formatPreviewFailureMessage(next.message, next.error, locale), true);
      }
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    } finally {
      setEstimatingStage1(false);
    }
  };

  const handleGenerateStage1Outfit = async () => {
    setGeneratingStage1(true);
    let tempBatchId: string | undefined;
    try {
      const payload = await prepareOutfitStage1();
      const preflight = await estimatePreview(payload);
      setStage1Estimate(preflight);
      if (preflight.error) {
        notify(formatPreviewFailureMessage(preflight.message, preflight.error, locale), true);
        return;
      }
      const baseSummary = selectedOutfitItems.map((i) => i.title).join(" + ");
      const garmentSummary = baseSummary || t("studio.toast.defaultOutfitTitle");
      tempBatchId = crypto.randomUUID();
      insertRunningBatch(
        createRunningOutputBatch({
          batchId: tempBatchId,
          stage: "outfit",
          title:
            stage1CandidateCount === 2
              ? `${garmentSummary}${t("studio.toast.abTitleSuffix")}`
              : garmentSummary,
          anchorProportion: proportionPayload,
          meta: {
            scene: "outfit",
            abMode: stage1CandidateCount === 2 ? "same_spec" : undefined,
            candidateCount: stage1CandidateCount,
            category: selectedOutfitItems[0]?.category ?? "outfit",
            subjectPhotoId,
            subjectAssetId: payload.subjectAssetId,
            garmentSummary,
          },
        }),
      );
      const refCount = 2 + (payload.referenceAssetIds?.length ?? 0);
      const confirmMessage = formatConfirmEstimateMessage(
        preflight,
        forceRefresh,
        refCount,
        locale,
      );
      const res = await generatePreview(payload, { confirmMessage });
      if (res.status === "succeeded") {
        const candidates = normalizePreviewCandidates(res);
        const updated = finalizeOutputBatch(tempBatchId, {
          resolvedBatchId: res.batchId,
          status: "succeeded",
          candidates,
          recommendedVariantIndex: res.recommendedVariantIndex,
          evaluatorStatus: res.evaluatorStatus,
          anchorProportion: proportionPayload,
          metaPatch: {
            providerLabel: res.label ?? res.provider,
            cached: res.cached,
          },
        });
        const targetBatchId = updated?.batchId ?? res.batchId ?? tempBatchId;
        const primaryUrl = res.url ?? candidates[0]?.url;
        if (primaryUrl) {
          void saveGeneratedImage(primaryUrl).catch(() => undefined);
        }
        const toastText =
          candidates.length >= 2
            ? t("studio.toast.outfitAbReady")
            : !anchor
              ? t("studio.toast.outfitNoAnchor")
              : t("studio.toast.outfitSaved");
        notify(toastText, false, {
          label: t("studio.toast.viewNow"),
          onClick: () => openBatchLightbox(targetBatchId),
        });
      } else if (res.status === "failed") {
        const errText = formatPreviewFailureMessage(res.message, res.error, locale);
        finalizeOutputBatch(tempBatchId, {
          status: "failed",
          metaPatch: { errorMessage: errText },
        });
        notify(errText, true);
      } else {
        const msg = translateError(res.message);
        finalizeOutputBatch(tempBatchId, {
          status: "unavailable",
          metaPatch: { errorMessage: msg },
        });
        notify(msg, true);
      }
    } catch (cause) {
      const rawMsg = messageOf(cause);
      const displayMsg = translateError(toErrorInput(cause));
      if (tempBatchId) {
        if (rawMsg === "已取消生成") {
          abortRunningBatch(tempBatchId);
        } else {
          finalizeOutputBatch(tempBatchId, {
            status: "failed",
            metaPatch: { errorMessage: displayMsg },
          });
        }
      }
      notify(displayMsg, true);
    } finally {
      setGeneratingStage1(false);
    }
  };

  const preserveBackground = !freestyle && selectedScenePresetId === "keep_original";

  const visibleLayers = overlayVisible ? overlayLayers.filter((layer) => layer.visible) : [];
  const hasPiece = Boolean(
    apparelForm.selectedWardrobeItemId ||
      apparelForm.garmentAssetId ||
      apparelForm.garmentPhotoId ||
      visibleLayers.length,
  );
  const hasOutfit = selectedOutfitItems.length > 0;
  const sourceKey = JSON.stringify([
    subjectPhotoId,
    apparelForm,
    selectedOutfitItems,
    lockHemWithOverlay,
    visibleLayers.map(({ cutoutSrc, ...layer }) => layer),
  ]);
  // A request may finish after the user switches subjects, items or gallery views.
  const currentStage = useRef({ sourceKey, stageView, rawViewUrl, anchor });
  useEffect(() => {
    currentStage.current = { sourceKey, stageView, rawViewUrl, anchor };
  }, [sourceKey, stageView, rawViewUrl, anchor]);
  // Bind manually promoted or restored anchors to the selection at the time of promotion.
  useEffect(() => {
    if (anchor && !anchor.sourceKey) setAnchor({ ...anchor, sourceKey });
  }, [anchor, sourceKey]);
  const route = lookRoute(lookMode, anchor, sourceKey, hasPiece || hasOutfit);
  const reuse = route === "reuse_anchor_stage2_only";
  const chaining = route === "chain_stage1_then_stage2";
  const canGenerate = Boolean(subjectPhotoId || reuse);
  const prepared = useRef<
    { key: string; value: Promise<NonNullable<LookInput["stage1"]>> } | undefined
  >(undefined);
  const buildCurrentPosePayload = async (): Promise<LookInput> => {
    let stage1: LookInput["stage1"];
    if (chaining) {
      const key = JSON.stringify([
        sourceKey,
        subjectDimensions,
        proportionPayload,
        forceRefresh,
        activeOverlayLayerId,
        visibleLayers.map((layer) => layer.cutoutSrc === layer.rawSrc),
      ]);
      if (prepared.current?.key !== key) {
        const value = (hasPiece ? prepareApparelStage1(true) : prepareOutfitStage1()).then(
          singleStage,
        );
        prepared.current = { key, value };
        void value.catch(() => {
          if (prepared.current?.value === value) prepared.current = undefined;
        });
      }
      stage1 = await prepared.current.value;
    }
    const originalSubjectAssetId =
      stage1?.subjectAssetId ?? (subjectPhotoId ? await ensureSubjectAsset() : undefined);
    const summary = hasPiece
      ? `${apparelForm.title || visibleLayers[0]?.name || t("studio.toast.defaultPieceTitle")} · ${apparelForm.garmentLengthCm}cm`
      : selectedOutfitItems.map((item) => item.title).join(" + ");
    return {
      mode: route === "subject_only_stage2" ? "subject_only" : "auto_pipeline",
      anchorResultAssetId: reuse ? anchor?.assetId : undefined,
      originalSubjectAssetId,
      stage1,
      posePreset: activePosePreset,
      framing: framing === "mid" ? "mid" : "full",
      preserveBackground,
      ...(!freestyle && {
        scenePresetId: selectedScenePresetId,
        customPoseNote: customPoseNote.trim() || undefined,
      }),
      garmentSummary: (reuse ? anchor?.garmentSummary : chaining ? summary : undefined)?.slice(
        0,
        240,
      ),
      sourceDimensions: subjectDimensions,
      quality: poseQuality,
      forceRefresh,
      candidateCount: poseCandidateCount,
      abMode: poseCandidateCount === 2 ? "same_spec" : undefined,
    };
  };

  const quoteKey = JSON.stringify([
    route,
    sourceKey,
    anchor?.assetId,
    subjectDimensions,
    proportionPayload,
    activePosePreset,
    customPoseNote,
    framing,
    selectedScenePresetId,
    poseQuality,
    forceRefresh,
    poseCandidateCount,
    activeOverlayLayerId,
  ]);
  const quoteLook = useEffectEvent(async (key: string) => {
    if (key !== quoteKey) return;
    return estimateLook(await buildCurrentPosePayload());
  });
  useEffect(() => {
    setPoseEstimate(undefined);
    if (!previewStatus?.configured || activeTab !== "poses" || !canGenerate || derivingPose) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void quoteLook(quoteKey)
        .then((estimate) => {
          if (!stale) setPoseEstimate(estimate);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [quoteKey, previewStatus?.configured, activeTab, canGenerate, derivingPose]);

  const handleEstimatePose = async () => {
    setEstimatingPose(true);
    try {
      const payload = await buildCurrentPosePayload();
      const next = await estimateLook(payload);
      setPoseEstimate(next);
      if (next.error) {
        notify(formatPreviewFailureMessage(next.message, next.error, locale), true);
      }
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    } finally {
      setEstimatingPose(false);
    }
  };

  const handleDerivePose = async () => {
    setPendingChain(chaining);
    setDerivingPose(true);
    let tempBatchId: string | undefined;
    try {
      const payload = await buildCurrentPosePayload();
      const preflight = await estimateLook(payload);
      setPoseEstimate(preflight);
      if (preflight.error) {
        notify(formatPreviewFailureMessage(preflight.message, preflight.error, locale), true);
        return;
      }
      if (!preflight.configured) {
        notify(preflight.message ?? t("studio.estimate.unconfigured"), true);
        return;
      }
      const presetLabel = t(`studio.poses.${activePosePreset}.label`);
      const scene = scenePresets.find((s) => s.id === selectedScenePresetId);
      const sceneLabel =
        selectedScenePresetId === "keep_original"
          ? t("studio.poses.scenePreserveOriginal")
          : selectedScenePresetId === "minimal_studio"
            ? t("studio.poses.sceneMinimalGrey")
            : ((locale === "en-US" ? scene?.nameEn : undefined) ??
              scene?.name ??
              selectedScenePresetId);
      tempBatchId = crypto.randomUUID();
      insertRunningBatch(
        createRunningOutputBatch({
          batchId: tempBatchId,
          stage: "pose",
          title: [chaining && t("studio.look.chain"), presetLabel, !freestyle && sceneLabel]
            .filter(Boolean)
            .join(" · "),
          anchorProportion: reuse ? anchor?.proportion : payload.stage1?.proportion,
          meta: {
            abMode: poseCandidateCount === 2 ? "same_spec" : undefined,
            candidateCount: poseCandidateCount,
            posePreset: activePosePreset,
            scenePresetId: payload.scenePresetId,
            garmentSummary: payload.garmentSummary,
            subjectPhotoId,
            subjectAssetId: payload.originalSubjectAssetId,
          },
        }),
      );
      const confirmMessage = [
        chaining ? t("studio.look.chain") : "",
        formatEstimateBadgeText(preflight, undefined, locale),
        freestyle &&
          t(
            preflight.creativePlanner === "llm" ? "studio.freestyle.llm" : "studio.freestyle.image",
          ),
        t("studio.look.confirm"),
      ]
        .filter(Boolean)
        .join("\n");
      const output = await generateLook(payload, { confirmMessage });
      const nextAnchor = resolvedLookAnchor(payload, output.resolvedAnchor, sourceKey);
      const current = currentStage.current;
      const sameSelection =
        current.sourceKey === sourceKey && current.anchor?.assetId === anchor?.assetId;
      if (nextAnchor && sameSelection) {
        if (current.stageView === "anchor" && current.rawViewUrl) {
          setPinnedStage(
            (prev) =>
              prev ?? { url: current.rawViewUrl ?? "", proportion: current.anchor?.proportion },
          );
        }
        setAnchor(nextAnchor);
        setMotionStartAssetId(nextAnchor.assetId);
      }
      const res = output.result;
      if (!res) throw new Error(formatPreviewFailureMessage(output.message, output.error, locale));
      if (res.status === "succeeded") {
        const candidates = normalizePreviewCandidates(res);
        const updated = finalizeOutputBatch(tempBatchId, {
          resolvedBatchId: res.batchId,
          status: "succeeded",
          candidates,
          recommendedVariantIndex: res.recommendedVariantIndex,
          evaluatorStatus: res.evaluatorStatus,
          metaPatch: {
            providerLabel: res.label ?? res.provider,
            cached: res.cached,
          },
        });
        const targetBatchId = updated?.batchId ?? res.batchId ?? tempBatchId;
        const primaryUrl = res.url ?? candidates[0]?.url;
        if (primaryUrl) {
          void saveGeneratedImage(primaryUrl).catch(() => undefined);
        }
        // Never overwrite the active central mirror stage; only record single-shot pose thumbnail shortcut passively.
        const primaryAssetId = res.assetId ?? candidates[0]?.assetId;
        if (
          candidates.length === 1 &&
          primaryAssetId &&
          sameSelection &&
          current.stageView !== activePosePreset
        ) {
          setDerivedPoses((prev) => ({
            ...prev,
            [activePosePreset]: {
              assetId: primaryAssetId,
              preserveBackground,
              customPoseNote: payload.customPoseNote,
              createdAt: Date.now(),
            },
          }));
        }
        const fallback =
          freestyle &&
          output.pipelineTrace.some((step) => step.warnings?.includes("freestyle_image_directed"));
        notify(
          fallback
            ? t("studio.freestyle.fallback")
            : t("studio.toast.poseSaved", { label: presetLabel }),
          false,
          {
            label: t("studio.toast.viewNow"),
            onClick: () => openBatchLightbox(targetBatchId),
          },
        );
      } else if (res.status === "failed") {
        const errText = formatPreviewFailureMessage(res.message, res.error, locale);
        finalizeOutputBatch(tempBatchId, {
          status: "failed",
          metaPatch: { errorMessage: errText },
        });
        notify(errText, true);
      } else {
        const msg = translateError(res.message);
        finalizeOutputBatch(tempBatchId, {
          status: "unavailable",
          metaPatch: { errorMessage: msg },
        });
        notify(msg, true);
      }
    } catch (cause) {
      const rawMsg = messageOf(cause);
      const displayMsg = translateError(toErrorInput(cause));
      if (tempBatchId) {
        if (rawMsg === "已取消衍生") {
          abortRunningBatch(tempBatchId);
        } else {
          finalizeOutputBatch(tempBatchId, {
            status: "failed",
            metaPatch: { errorMessage: displayMsg },
          });
        }
      }
      notify(displayMsg, true);
    } finally {
      setDerivingPose(false);
    }
  };

  const buildCurrentMotionPayload = () => {
    const startId = motionStartAssetId || anchor?.assetId;
    if (!startId) {
      throw new Error(t("studio.toast.needAnchor"));
    }
    return buildStudioMotionCreatePayload({
      startAssetId: startId,
      endAssetId: motionEndAssetId || undefined,
      mode: motionMode,
      motionPreset,
      durationSec: motionDurationSec,
      customMotionNote,
      forceRefresh,
    });
  };

  const handleEstimateMotion = async () => {
    setEstimatingMotion(true);
    try {
      const payload = buildCurrentMotionPayload();
      const next = await estimateMotionPreview(payload);
      setMotionEstimate(next);
      if (next.available === false) {
        notify(
          next.reason ? translateError(next.reason) : t("studio.toast.motionUnavailable"),
          true,
        );
      } else if (next.error) {
        notify(formatPreviewFailureMessage(next.message, next.error, locale), true);
      }
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    } finally {
      setEstimatingMotion(false);
    }
  };

  const startMotionPolling = (jobId: string, batchId: string) => {
    clearMotionPolling();
    motionPollTimerRef.current = window.setInterval(() => {
      void getMotionJob(jobId)
        .then((job) => {
          const decision = evaluateMotionJobPoll(job);
          if (decision === "continue") {
            setMotionResult((prev) => ({ ...prev, status: job.status, jobId }));
            return;
          }
          clearMotionPolling();
          if (decision === "succeeded") {
            const resolvedUrl = job.url ?? (job.assetId ? assetUrl(job.assetId) : undefined);
            setMotionResult({
              status: "succeeded",
              available: job.available,
              jobId,
              assetId: job.assetId,
              url: resolvedUrl,
              mime: job.mime,
            });
            if (job.assetId) {
              finalizeOutputBatch(batchId, {
                status: "succeeded",
                candidates: [
                  {
                    variantIndex: 0,
                    label: "A",
                    assetId: job.assetId,
                    url: resolvedUrl ?? assetUrl(job.assetId),
                    mime: job.mime,
                  },
                ],
                metaPatch: { jobId, mime: job.mime },
              });
            } else {
              finalizeOutputBatch(batchId, { status: "succeeded", metaPatch: { jobId } });
            }
            notify(t("studio.toast.motionSavedGallery"), false, {
              label: t("studio.toast.viewNow"),
              onClick: () => openBatchLightbox(batchId),
            });
          } else if (decision === "unavailable") {
            const reason = job.reason ?? job.message;
            setMotionResult({
              status: "unavailable",
              available: false,
              reason,
              jobId,
            });
            finalizeOutputBatch(batchId, {
              status: "unavailable",
              metaPatch: { jobId, errorMessage: reason },
            });
            notify(
              job.reason ? translateError(job.reason) : t("studio.toast.motionUnavailable"),
              true,
            );
          } else {
            const errText = formatPreviewFailureMessage(job.message, job.error, locale);
            setMotionResult({
              status: "failed",
              message: job.message,
              jobId,
            });
            finalizeOutputBatch(batchId, {
              status: "failed",
              metaPatch: { jobId, errorMessage: errText },
            });
            notify(errText, true);
          }
        })
        .catch((cause) => {
          clearMotionPolling();
          const msg = translateError(toErrorInput(cause));
          finalizeOutputBatch(batchId, {
            status: "failed",
            metaPatch: { errorMessage: msg },
          });
          notify(msg, true);
        });
    }, 2000);
  };

  const handleCreateMotion = async () => {
    setCreatingMotion(true);
    let tempBatchId: string | undefined;
    try {
      const payload = buildCurrentMotionPayload();
      const preflight = await estimateMotionPreview(payload);
      setMotionEstimate(preflight);
      if (preflight.available === false) {
        const reason = preflight.reason
          ? translateError(preflight.reason)
          : t("studio.motion.unavailableFallback");
        setMotionResult({
          status: "unavailable",
          available: false,
          reason,
        });
        notify(reason, true);
        return;
      }
      if (preflight.error) {
        notify(formatPreviewFailureMessage(preflight.message, preflight.error, locale), true);
        return;
      }
      const motionLabel = t(`studio.motion.${motionPreset}.label`);
      tempBatchId = crypto.randomUUID();
      insertRunningBatch(
        createRunningOutputBatch({
          batchId: tempBatchId,
          stage: "motion",
          title: `${t("studio.toast.motionTitlePrefix")} · ${motionLabel} (${motionDurationSec}s)`,
          meta: {
            motionMode,
            motionPreset,
            durationSec: motionDurationSec,
            garmentSummary: anchor?.garmentSummary,
            subjectPhotoId,
            subjectAssetId,
          },
        }),
      );
      const confirmMessage = formatConfirmEstimateMessage(
        preflight,
        forceRefresh,
        payload.endAssetId ? 2 : 1,
        locale,
      );
      const res = await createMotionPreview(payload, { confirmMessage });
      if (res.available === false || res.status === "unavailable") {
        const reason = res.reason ?? res.message;
        setMotionResult({
          status: "unavailable",
          available: false,
          reason,
        });
        finalizeOutputBatch(tempBatchId, {
          status: "unavailable",
          metaPatch: { errorMessage: reason },
        });
        notify(reason ? translateError(reason) : t("studio.toast.motionUnavailable"), true);
        return;
      }
      if (res.status === "succeeded") {
        const resolvedUrl = res.url ?? (res.assetId ? assetUrl(res.assetId) : undefined);
        setMotionResult({
          status: "succeeded",
          available: res.available,
          jobId: res.jobId,
          assetId: res.assetId,
          url: resolvedUrl,
          mime: res.mime,
        });
        finalizeOutputBatch(tempBatchId, {
          status: "succeeded",
          candidates: res.assetId
            ? [
                {
                  variantIndex: 0,
                  label: "A",
                  assetId: res.assetId,
                  url: resolvedUrl ?? assetUrl(res.assetId),
                  mime: res.mime,
                },
              ]
            : [],
          metaPatch: { jobId: res.jobId, mime: res.mime },
        });
        const capturedId = tempBatchId;
        notify(t("studio.toast.motionSavedGallery"), false, {
          label: t("studio.toast.viewNow"),
          onClick: () => openBatchLightbox(capturedId),
        });
      } else if (res.status === "queued" || res.status === "running") {
        setMotionResult({
          status: res.status,
          available: res.available,
          jobId: res.jobId,
        });
        if (res.jobId) {
          startMotionPolling(res.jobId, tempBatchId);
          notify(t("studio.toast.motionQueuedGallery"));
        }
      } else {
        const errText = formatPreviewFailureMessage(res.message, res.error, locale);
        setMotionResult({ status: "failed", message: res.message });
        finalizeOutputBatch(tempBatchId, {
          status: "failed",
          metaPatch: { errorMessage: errText },
        });
        notify(errText, true);
      }
    } catch (cause) {
      const rawMsg = messageOf(cause);
      const displayMsg = translateError(toErrorInput(cause));
      if (tempBatchId) {
        if (rawMsg === "已取消生成动图") {
          abortRunningBatch(tempBatchId);
        } else {
          finalizeOutputBatch(tempBatchId, {
            status: "failed",
            metaPatch: { errorMessage: displayMsg },
          });
        }
      }
      notify(displayMsg, true);
    } finally {
      setCreatingMotion(false);
    }
  };

  const handleSaveLook = async () => {
    if (!anchor || !subjectPhotoId) {
      notify(t("studio.toast.needStage1ForSave"), true);
      return;
    }
    setSavingLook(true);
    try {
      const look: StudioLookRecord = {
        id: crypto.randomUUID(),
        title: anchor.garmentSummary,
        scene: anchor.scene,
        subjectPhotoId,
        subjectAssetId,
        anchorResultAssetId: anchor.assetId,
        anchorLocalPhotoId: anchor.localPhotoId,
        anchorProportion: anchor.proportion,
        garmentSummary: anchor.garmentSummary,
        items:
          anchor.scene === "outfit" && selectedOutfitItems.length > 0
            ? selectedOutfitItems.map((item) => ({
                id: item.id,
                category: item.category,
                title: item.title,
                assetId: item.assetId,
                lengthCm: item.measurements.lengthCm,
                chestCm: item.measurements.chestCm,
                shoulderWidthCm: item.measurements.shoulderWidthCm,
                sleeveLengthCm: item.measurements.sleeveLengthCm,
              }))
            : [
                {
                  id: apparelForm.selectedWardrobeItemId ?? "manual",
                  category: "top",
                  title: apparelForm.title.trim() || t("studio.toast.defaultPieceTitle"),
                  assetId: apparelForm.garmentAssetId,
                  lengthCm: apparelForm.garmentLengthCm,
                  chestCm: apparelForm.garmentChestCm,
                  shoulderWidthCm: apparelForm.garmentShoulderCm,
                  sleeveLengthCm: apparelForm.sleeveLengthCm,
                  fit: apparelForm.fitStyle || undefined,
                  fabric: apparelForm.fabric.trim() || undefined,
                  selectedSize: apparelForm.selectedSize.trim() || undefined,
                },
              ],
        derivedPoses,
        createdAt: Date.now(),
      };
      await upsertStudioLook(look);
      setLooks(await listStudioLooks());
      setLibraryOpen(true);
      notify(t("studio.toast.lookSaved"));
    } catch (cause) {
      notify(translateError(toErrorInput(cause)), true);
    } finally {
      setSavingLook(false);
    }
  };

  const handleRestoreLook = (look: StudioLookRecord) => {
    setSubjectPhotoId(look.subjectPhotoId);
    if (look.subjectAssetId) {
      setSubjectAssetId(look.subjectAssetId);
    }
    setAnchor({
      scene: look.scene,
      assetId: look.anchorResultAssetId,
      localPhotoId: look.anchorLocalPhotoId ?? "",
      url: assetUrl(look.anchorResultAssetId),
      proportion: look.anchorProportion,
      garmentSummary: look.garmentSummary,
    });
    setDerivedPoses({ ...look.derivedPoses });
    setMotionStartAssetId(look.anchorResultAssetId);
    if (look.scene === "apparel" && look.items[0]) {
      const first = look.items[0];
      setApparelForm((prev) => ({
        ...prev,
        title: first.title,
        garmentAssetId: first.assetId,
        garmentLengthCm: first.lengthCm ?? prev.garmentLengthCm,
        garmentChestCm: first.chestCm ?? prev.garmentChestCm,
        garmentShoulderCm: first.shoulderWidthCm ?? prev.garmentShoulderCm,
        sleeveLengthCm: first.sleeveLengthCm,
        fitStyle: (first.fit as "" | "slim" | "regular" | "oversized") ?? "",
        fabric: first.fabric ?? "",
        selectedSize: first.selectedSize ?? prev.selectedSize,
      }));
    }
    switchStageView("anchor");
    setLibraryOpen(false);
    notify(t("studio.toast.lookRestored", { title: look.title }));
  };

  const handleDeleteLook = async (id: string) => {
    await deleteStudioLook(id);
    setLooks(await listStudioLooks());
    notify(t("studio.toast.lookDeleted"));
  };

  return {
    profile,
    previewStatus,
    wardrobeItems,
    wardrobeCategory,
    setWardrobeCategory,
    looks,
    outputBatches,
    unreadOutputsCount,
    isOutputsOpen,
    setIsOutputsOpen,
    activeLightboxBatchId,
    activeLightboxFocusIndex,
    submittingWinner,
    openOutputsGallery,
    closeOutputsGallery,
    openBatchLightbox,
    closeBatchLightbox,
    promoteCandidateToAnchor,
    selectABWinner,
    deleteOutputBatch,
    preferenceProfile,
    preferenceSummaryLine,
    stage1CandidateCount,
    setStage1CandidateCount: (count: 1 | 2) => {
      setStage1CandidateCount(count);
      setStage1Estimate(undefined);
    },
    stage1ABMode,
    setStage1ABMode: (mode: ABMode) => {
      setStage1ABMode(mode);
      setStage1Estimate(undefined);
    },
    compareGarmentForm,
    setCompareGarmentForm: (
      updater: (prev: StudioCompareGarmentForm) => StudioCompareGarmentForm,
    ) => {
      setStage1Estimate(undefined);
      setCompareGarmentForm(updater);
    },
    poseCandidateCount,
    setPoseCandidateCount: (count: 1 | 2) => {
      setPoseCandidateCount(count);
      setPoseEstimate(undefined);
    },
    sceneControls: {
      freestyle,
      setFreestyle: (enabled: boolean) => {
        if (enabled === freestyle) return;
        if (enabled) manualPose.current = activePosePreset;
        setActivePosePreset(enabled ? "ai_freestyle" : manualPose.current);
        setPoseEstimate(undefined);
      },
      mode: lookMode,
      setMode: setLookMode,
      presets: scenePresets,
      selected: selectedScenePresetId,
      select: setSelectedScenePresetId,
      replace: setScenePresets,
      canGenerate,
      chaining: derivingPose ? pendingChain : chaining,
      busy: derivingPose,
    },
    reuse,
    scenePresets,
    scenesDir,
    selectedScenePresetId,
    setSelectedScenePresetId: (id: string) => {
      setSelectedScenePresetId(id);
      setPoseEstimate(undefined);
    },
    profileFullBodyId,
    profilePortraitId,
    subjectPhotoId,
    setSubjectPhotoId,
    subjectUrl,
    subjectDimensions,
    calFraming,
    anchors,
    setAnchors,
    hasStoredCalibration,
    setHasStoredCalibration,
    cameraMeta,
    setCameraMeta: (next: PhotoCameraMeta) => {
      setCameraMeta(next);
      if (subjectPhotoId) {
        void savePhotoCameraMeta(subjectPhotoId, next);
      }
    },
    calibrationOpen,
    setCalibrationOpen,
    activeTab,
    setActiveTab,
    stageView,
    switchStageView,
    framing,
    setFraming,
    showGuides,
    setShowGuides,
    compareOriginal,
    setCompareOriginal,
    blendWhiteBackdrop,
    setBlendWhiteBackdrop,
    overlayLayers,
    activeOverlayLayerId,
    setActiveOverlayLayerId,
    overlayVisible,
    setOverlayVisible,
    lockHemWithOverlay,
    setLockHemWithOverlay,
    applyOverlaySource,
    handleApplyPayloadToOverlay,
    handleApplyWardrobeItemToOverlay,
    handleDropFileOnStage,
    updateOverlayLayer,
    resetOverlayLayer,
    bringOverlayForward: (id: string) => stepOverlayZIndex(id, 1),
    sendOverlayBackward: (id: string) => stepOverlayZIndex(id, -1),
    removeOverlayLayer,
    clearOverlayLayers,
    openAccordion,
    setOpenAccordion,
    forceRefresh,
    setForceRefresh,
    apparelForm,
    setApparelForm: (updater: (prev: StudioApparelFormState) => StudioApparelFormState) => {
      setStage1Estimate(undefined);
      setApparelForm(updater);
    },
    selectedOutfitItems,
    toggleOutfitItem: (item: WardrobeItem) => {
      setStage1Estimate(undefined);
      setSelectedOutfitItems((prev) => {
        const exists = prev.some((entry) => entry.id === item.id);
        const next = exists ? prev.filter((entry) => entry.id !== item.id) : [...prev, item];
        history.push(captureSnapshot({ selectedOutfitItemIds: next.map((entry) => entry.id) }));
        return next;
      });
    },
    anchor,
    derivedPoses,
    activePosePreset,
    setActivePosePreset,
    customPoseNote,
    setCustomPoseNote: (value: string) => {
      setCustomPoseNote(value);
      setPoseEstimate(undefined);
    },
    poseQuality,
    setPoseQuality: (value: "low" | "medium" | "high") => {
      setPoseQuality(value);
      setPoseEstimate(undefined);
    },
    motionMode,
    setMotionMode,
    motionPreset,
    setMotionPreset,
    motionDurationSec,
    setMotionDurationSec,
    motionStartAssetId,
    setMotionStartAssetId,
    motionEndAssetId,
    setMotionEndAssetId,
    customMotionNote,
    setCustomMotionNote,
    motionEstimate,
    motionResult,
    stage1Estimate,
    poseEstimate,
    estimatingStage1,
    generatingStage1,
    estimatingPose,
    derivingPose,
    estimatingMotion,
    creatingMotion,
    savingLook,
    libraryOpen,
    setLibraryOpen,
    toast,
    notify,
    wipeToken,
    previousWipeUrl,
    stageTransition,
    currentViewUrl,
    displayedProportion: pinnedStage?.proportion ?? anchor?.proportion,
    shouldMultiplyBlend,
    isVideoView,
    proportion,
    proportionPayload,
    hotspots,
    history,
    captureSnapshot,
    handleUndo,
    handleRedo,
    handleUploadSubjectFile,
    handleUploadGarmentFile,
    handleEstimateStage1Apparel,
    handleGenerateStage1Apparel,
    handleEstimateStage1Outfit,
    handleGenerateStage1Outfit,
    handleEstimatePose,
    handleDerivePose,
    handleEstimateMotion,
    handleCreateMotion,
    handleSaveLook,
    handleRestoreLook,
    handleDeleteLook,
    changeCalFraming: (nextFraming: "full_body" | "half_body") => {
      setCalFraming(nextFraming);
      const def =
        nextFraming === "full_body" ? DEFAULT_FULL_BODY_ANCHORS : DEFAULT_HALF_BODY_ANCHORS;
      setAnchors(def);
      setHasStoredCalibration(true);
      if (subjectPhotoId) {
        void savePhotoCalibration(subjectPhotoId, {
          framing: nextFraming,
          anchors: def,
          camera: cameraMeta,
          updatedAt: new Date().toISOString(),
        });
      }
    },
    resetAnchors: () => {
      const def =
        calFraming === "full_body" ? DEFAULT_FULL_BODY_ANCHORS : DEFAULT_HALF_BODY_ANCHORS;
      setAnchors(def);
      setHasStoredCalibration(false);
    },
    persistSubjectAnchors: (next: BodyPhotoAnchors) => {
      setAnchors(next);
      setHasStoredCalibration(true);
      if (subjectPhotoId) {
        void savePhotoCalibration(subjectPhotoId, {
          framing: calFraming,
          anchors: next,
          camera: cameraMeta,
          updatedAt: new Date().toISOString(),
        });
      }
    },
  };
}

export type StudioController = ReturnType<typeof useStudioController>;
