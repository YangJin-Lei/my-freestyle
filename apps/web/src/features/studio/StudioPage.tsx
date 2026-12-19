import "./studio.css";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../lib/i18n";
import { StudioOutputsModal } from "./gallery/StudioOutputsModal";
import { readBackdrop, StudioBottomDock } from "./StudioBottomDock";
import { StudioLeftRail } from "./StudioLeftRail";
import { StudioLibraryDrawer } from "./StudioLibraryDrawer";
import { StudioRightPanel } from "./StudioRightPanel";
import { StudioStage } from "./StudioStage";
import { StudioTopBar } from "./StudioTopBar";
import { StudioVariantB } from "./StudioVariantB";
import type { StudioVariant } from "./types";
import { useStudioController } from "./useStudioController";

export interface StudioPageProps {
  readonly variant?: StudioVariant;
}

export function StudioPage(props: StudioPageProps) {
  const { t } = useI18n();
  const [variant, setVariant] = useState<StudioVariant>(props.variant ?? "a");
  const rootRef = useRef<HTMLDivElement>(null);
  const hiddenFileInputRef = useRef<HTMLInputElement>(null);
  const ctrl = useStudioController();
  const [backdrop, setBackdrop] = useState(readBackdrop);

  useEffect(() => {
    if (props.variant) {
      setVariant(props.variant);
    }
  }, [props.variant]);

  const handleSwitchVariant = (next: StudioVariant) => {
    setVariant(next);
    window.location.hash = next === "b" ? "#/studio-b" : "#/studio";
  };

  if (variant === "b") {
    return <StudioVariantB ctrl={ctrl} onSwitchVariant={handleSwitchVariant} />;
  }

  const handleParallaxMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = rootRef.current;
    if (!el || window.innerWidth < 1100) return;
    const x = event.clientX / Math.max(1, window.innerWidth) - 0.5;
    const y = event.clientY / Math.max(1, window.innerHeight) - 0.5;
    el.style.setProperty("--bx", `${(-x * 22).toFixed(1)}px`);
    el.style.setProperty("--by", `${(-y * 12).toFixed(1)}px`);
    el.style.setProperty("--mx", `${(x * 10).toFixed(1)}px`);
  };

  const pendingLabel = ctrl.generatingStage1
    ? t("studio.stage.pendingStage1")
    : ctrl.derivingPose
      ? ctrl.sceneControls.chaining
        ? t("studio.look.chain")
        : t("studio.stage.pendingStage2")
      : ctrl.creatingMotion ||
          ctrl.motionResult.status === "queued" ||
          ctrl.motionResult.status === "running"
        ? t("studio.stage.pendingMotion")
        : undefined;

  return (
    <div className="studio-root" ref={rootRef} onPointerMove={handleParallaxMove}>
      <div
        className="studio-scene-bg"
        data-backdrop={ctrl.blendWhiteBackdrop ? backdrop : undefined}
      />
      <div className="studio-vignette" />

      <div className="studio-stage-layer">
        <StudioStage
          stageView={ctrl.stageView}
          framing={ctrl.framing}
          currentImageUrl={ctrl.currentViewUrl}
          isVideoView={ctrl.isVideoView}
          previousWipeUrl={ctrl.previousWipeUrl}
          wipeToken={ctrl.wipeToken}
          transition={ctrl.stageTransition}
          subjectPhotoUrl={ctrl.subjectUrl}
          shouldMultiplyBlend={ctrl.shouldMultiplyBlend}
          compareOriginal={ctrl.compareOriginal}
          showGuides={ctrl.showGuides}
          proportion={
            ctrl.stageView === "anchor" && ctrl.displayedProportion
              ? ctrl.displayedProportion
              : ctrl.proportion
          }
          calibrationOpen={ctrl.calibrationOpen}
          calFraming={ctrl.calFraming}
          anchors={ctrl.anchors}
          onChangeAnchors={ctrl.persistSubjectAnchors}
          hotspots={ctrl.hotspots}
          onHotspotClick={(spot) => {
            if (
              ctrl.activeTab === "calibration" ||
              ctrl.activeTab === "poses" ||
              ctrl.activeTab === "motion"
            ) {
              ctrl.setActiveTab("apparel");
            }
            ctrl.setOpenAccordion(spot.accordionTarget);
          }}
          pendingLabel={pendingLabel}
          toast={ctrl.toast}
          onEmptyUploadClick={() => hiddenFileInputRef.current?.click()}
          subjectDimensions={ctrl.subjectDimensions}
          overlayLayers={ctrl.overlayLayers}
          activeOverlayLayerId={ctrl.activeOverlayLayerId}
          overlayVisible={ctrl.overlayVisible}
          onSelectOverlayLayer={ctrl.setActiveOverlayLayerId}
          onUpdateOverlayLayer={ctrl.updateOverlayLayer}
          onResetOverlayLayer={ctrl.resetOverlayLayer}
          onBringOverlayForward={ctrl.bringOverlayForward}
          onSendOverlayBackward={ctrl.sendOverlayBackward}
          onRemoveOverlayLayer={ctrl.removeOverlayLayer}
          onDropOverlayPayload={ctrl.handleApplyPayloadToOverlay}
          onDropOverlayFile={(file) => void ctrl.handleDropFileOnStage(file)}
        />
      </div>

      <StudioTopBar
        activeTab={ctrl.activeTab}
        onSelectTab={(tab) => {
          ctrl.setActiveTab(tab);
          ctrl.history.push(ctrl.captureSnapshot({ tab }));
        }}
        libraryOpen={ctrl.libraryOpen}
        libraryCount={ctrl.looks.length}
        onToggleLibrary={() => ctrl.setLibraryOpen((open) => !open)}
        outputsOpen={ctrl.isOutputsOpen}
        unreadOutputsCount={ctrl.unreadOutputsCount}
        onOpenOutputs={ctrl.openOutputsGallery}
        variant={variant}
        onSwitchVariant={handleSwitchVariant}
      />

      <main className="studio-workspace">
        <StudioLeftRail
          profile={ctrl.profile}
          subjectPhotoUrl={ctrl.subjectUrl}
          cameraMeta={ctrl.cameraMeta}
          estimatedDistanceCm={ctrl.proportion?.cameraPerspective?.estimatedDistanceCm}
          activeTab={ctrl.activeTab}
          onSelectTab={(tab) => {
            ctrl.setActiveTab(tab);
            ctrl.history.push(ctrl.captureSnapshot({ tab }));
          }}
          anchor={ctrl.anchor}
          derivedPoses={ctrl.derivedPoses}
          motionResult={ctrl.motionResult}
          stageView={ctrl.stageView}
          onSelectView={(view) => {
            ctrl.switchStageView(view);
            ctrl.history.push(ctrl.captureSnapshot({ stageView: view }));
          }}
          onJumpToPosePreset={(preset) => {
            ctrl.setActivePosePreset(preset);
            ctrl.setActiveTab("poses");
            ctrl.history.push(ctrl.captureSnapshot({ tab: "poses", activePosePreset: preset }));
          }}
          onJumpToMotion={() => {
            ctrl.setActiveTab("motion");
            ctrl.history.push(ctrl.captureSnapshot({ tab: "motion" }));
          }}
        />

        <div aria-hidden="true" />

        <StudioRightPanel
          activeTab={ctrl.activeTab}
          previewStatus={ctrl.previewStatus}
          subjectPhotoId={ctrl.subjectPhotoId}
          profileFullBodyId={ctrl.profileFullBodyId}
          profilePortraitId={ctrl.profilePortraitId}
          onSelectSubjectPhoto={(id) => {
            ctrl.setSubjectPhotoId(id);
            ctrl.switchStageView("subject");
          }}
          onUploadSubjectFile={(file) => void ctrl.handleUploadSubjectFile(file)}
          calFraming={ctrl.calFraming}
          onChangeCalFraming={ctrl.changeCalFraming}
          calibrationOpen={ctrl.calibrationOpen}
          onToggleCalibration={() => {
            if (!ctrl.calibrationOpen) {
              ctrl.switchStageView("subject");
            }
            ctrl.setCalibrationOpen((open) => !open);
          }}
          onResetAnchors={ctrl.resetAnchors}
          cameraMeta={ctrl.cameraMeta}
          onChangeCameraMeta={ctrl.setCameraMeta}
          proportion={ctrl.proportion}
          wardrobeItems={ctrl.wardrobeItems}
          wardrobeCategory={ctrl.wardrobeCategory}
          onChangeWardrobeCategory={ctrl.setWardrobeCategory}
          apparelForm={ctrl.apparelForm}
          onChangeApparelForm={ctrl.setApparelForm}
          onUploadGarmentFile={(file) => void ctrl.handleUploadGarmentFile(file)}
          openAccordion={ctrl.openAccordion}
          onToggleAccordion={(key) => ctrl.setOpenAccordion((prev) => (prev === key ? null : key))}
          forceRefresh={ctrl.forceRefresh}
          onToggleForceRefresh={ctrl.setForceRefresh}
          stage1Estimate={ctrl.stage1Estimate}
          estimatingStage1={ctrl.estimatingStage1}
          generatingStage1={ctrl.generatingStage1}
          onEstimateStage1Apparel={() => void ctrl.handleEstimateStage1Apparel()}
          onGenerateStage1Apparel={() => void ctrl.handleGenerateStage1Apparel()}
          selectedOutfitItems={ctrl.selectedOutfitItems}
          onToggleOutfitItem={ctrl.toggleOutfitItem}
          onEstimateStage1Outfit={() => void ctrl.handleEstimateStage1Outfit()}
          onGenerateStage1Outfit={() => void ctrl.handleGenerateStage1Outfit()}
          anchor={ctrl.anchor}
          activePosePreset={ctrl.activePosePreset}
          onSelectPosePreset={(preset) => {
            ctrl.setActivePosePreset(preset);
            if (ctrl.derivedPoses[preset]) {
              ctrl.switchStageView(preset);
            }
            ctrl.history.push(ctrl.captureSnapshot({ activePosePreset: preset }));
          }}
          sceneControls={ctrl.sceneControls}
          reuse={ctrl.reuse}
          customPoseNote={ctrl.customPoseNote}
          onChangeCustomPoseNote={ctrl.setCustomPoseNote}
          poseQuality={ctrl.poseQuality}
          onChangePoseQuality={ctrl.setPoseQuality}
          derivedPoses={ctrl.derivedPoses}
          poseEstimate={ctrl.poseEstimate}
          estimatingPose={ctrl.estimatingPose}
          derivingPose={ctrl.derivingPose}
          onEstimatePose={() => void ctrl.handleEstimatePose()}
          onDerivePose={() => void ctrl.handleDerivePose()}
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
          motionEstimate={ctrl.motionEstimate}
          motionResult={ctrl.motionResult}
          estimatingMotion={ctrl.estimatingMotion}
          creatingMotion={ctrl.creatingMotion}
          onEstimateMotion={() => void ctrl.handleEstimateMotion()}
          onCreateMotion={() => void ctrl.handleCreateMotion()}
          onViewMotionInStage={() => ctrl.switchStageView("motion")}
          preferenceSummaryLine={ctrl.preferenceSummaryLine}
          stage1CandidateCount={ctrl.stage1CandidateCount}
          onChangeStage1CandidateCount={ctrl.setStage1CandidateCount}
          stage1ABMode={ctrl.stage1ABMode}
          onChangeStage1ABMode={ctrl.setStage1ABMode}
          compareGarmentForm={ctrl.compareGarmentForm}
          onChangeCompareGarmentForm={ctrl.setCompareGarmentForm}
          poseCandidateCount={ctrl.poseCandidateCount}
          onChangePoseCandidateCount={ctrl.setPoseCandidateCount}
          overlayLayerCount={ctrl.overlayLayers.length}
          lockHemWithOverlay={ctrl.lockHemWithOverlay}
          onToggleLockHemWithOverlay={ctrl.setLockHemWithOverlay}
          onApplyPayloadToOverlay={ctrl.handleApplyPayloadToOverlay}
          onApplyWardrobeItemToOverlay={ctrl.handleApplyWardrobeItemToOverlay}
          onClearOverlayLayers={ctrl.clearOverlayLayers}
        />
      </main>

      <StudioBottomDock
        backdrop={backdrop}
        onBackdrop={(id) => {
          setBackdrop(id);
          ctrl.setBlendWhiteBackdrop(true);
        }}
        canUndo={ctrl.history.canUndo}
        canRedo={ctrl.history.canRedo}
        onUndo={ctrl.handleUndo}
        onRedo={ctrl.handleRedo}
        framing={ctrl.framing}
        onChangeFraming={(nextFraming) => {
          ctrl.setFraming(nextFraming);
          ctrl.history.push(ctrl.captureSnapshot({ framing: nextFraming }));
        }}
        showGuides={ctrl.showGuides}
        onToggleGuides={() => {
          const next = !ctrl.showGuides;
          ctrl.setShowGuides(next);
          ctrl.history.push(ctrl.captureSnapshot({ showGuides: next }));
        }}
        overlayVisible={ctrl.overlayVisible}
        overlayLayerCount={ctrl.overlayLayers.length}
        onToggleOverlay={() => ctrl.setOverlayVisible((v) => !v)}
        compareOriginal={ctrl.compareOriginal}
        onToggleCompare={() => {
          const next = !ctrl.compareOriginal;
          ctrl.setCompareOriginal(next);
          ctrl.history.push(ctrl.captureSnapshot({ compareOriginal: next }));
        }}
        canCompare={Boolean(ctrl.subjectUrl && ctrl.stageView !== "subject")}
        blendWhiteBackdrop={ctrl.blendWhiteBackdrop}
        onToggleBlendWhiteBackdrop={() => ctrl.setBlendWhiteBackdrop((v) => !v)}
        canSaveLook={Boolean(ctrl.anchor && ctrl.subjectPhotoId)}
        savingLook={ctrl.savingLook}
        onSaveLook={() => void ctrl.handleSaveLook()}
      />

      <StudioLibraryDrawer
        open={ctrl.libraryOpen}
        looks={ctrl.looks}
        onClose={() => ctrl.setLibraryOpen(false)}
        onRestoreLook={ctrl.handleRestoreLook}
        onDeleteLook={(id) => void ctrl.handleDeleteLook(id)}
      />

      <StudioOutputsModal
        open={ctrl.isOutputsOpen}
        theme="vell"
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
        ref={hiddenFileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            void ctrl.handleUploadSubjectFile(file);
          }
          event.target.value = "";
        }}
      />
    </div>
  );
}
