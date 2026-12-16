import type { MotionMode, MotionPresetId, PosePresetId } from "../../api";
import { type I18nKey, useI18n } from "../../lib/i18n";
import { formatEstimateBadgeText } from "../../lib/preview";
import {
  MOTION_MODE_OPTIONS,
  MOTION_PRESETS,
  POSE_PRESETS,
  type StudioAnchorState,
  type StudioMotionResult,
} from "./types";

const MOTION_MODE_KEYS: Readonly<Record<MotionMode, I18nKey>> = {
  single_image_motion: "studio.motion.modeSingle",
  first_last_frame_turn: "studio.motion.modeFirstLast",
};

const MOTION_PRESET_KEYS: Readonly<
  Record<MotionPresetId, { readonly label: I18nKey; readonly desc: I18nKey }>
> = {
  subtle_breeze: {
    label: "studio.motion.subtle_breeze.label",
    desc: "studio.motion.subtle_breeze.description",
  },
  slow_turn: {
    label: "studio.motion.slow_turn.label",
    desc: "studio.motion.slow_turn.description",
  },
  casual_walk: {
    label: "studio.motion.casual_walk.label",
    desc: "studio.motion.casual_walk.description",
  },
  fabric_showcase: {
    label: "studio.motion.fabric_showcase.label",
    desc: "studio.motion.fabric_showcase.description",
  },
};

const POSE_LABEL_KEYS: Readonly<Record<PosePresetId, I18nKey>> = {
  three_quarter_turn: "studio.poses.three_quarter_turn.label",
  hands_in_pockets: "studio.poses.hands_in_pockets.label",
  walking_stride: "studio.poses.walking_stride.label",
  slight_lean: "studio.poses.slight_lean.label",
  back_three_quarter: "studio.poses.back_three_quarter.label",
};

export interface StudioMotionPanelProps {
  readonly anchor?: StudioAnchorState;
  readonly derivedPoses: Partial<Record<PosePresetId, { readonly assetId: string }>>;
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
  readonly forceRefresh: boolean;
  readonly onToggleForceRefresh: (value: boolean) => void;
  readonly motionEstimate?: {
    readonly configured: boolean;
    readonly cacheHit: boolean;
    readonly available?: boolean;
    readonly reason?: string;
    readonly resolution: { readonly width: number; readonly height: number };
    readonly estimatedCostCny?: { readonly min: number; readonly max: number };
    readonly estimatedCostUsd?: { readonly min: number; readonly max: number };
    readonly currencyDisplay?: string;
    readonly error?: {
      readonly code: string;
      readonly retryable: boolean;
    };
  };
  readonly motionResult: StudioMotionResult;
  readonly estimatingMotion: boolean;
  readonly creatingMotion: boolean;
  readonly onEstimateMotion: () => void;
  readonly onCreateMotion: () => void;
  readonly onViewMotionInStage: () => void;
}

export function StudioMotionPanel(props: StudioMotionPanelProps) {
  const { locale, t, translateError } = useI18n();
  const frameCandidates: Array<{ assetId: string; label: string }> = [];
  if (props.anchor) {
    frameCandidates.push({
      assetId: props.anchor.assetId,
      label: t("studio.motion.candidateAnchorPrefix", { summary: props.anchor.garmentSummary }),
    });
  }
  for (const preset of POSE_PRESETS) {
    const derived = props.derivedPoses[preset.id];
    if (derived) {
      frameCandidates.push({
        assetId: derived.assetId,
        label: t("studio.motion.candidatePosePrefix", { label: t(POSE_LABEL_KEYS[preset.id]) }),
      });
    }
  }

  const isUnavailable =
    props.motionEstimate?.available === false ||
    props.motionResult.available === false ||
    props.motionResult.status === "unavailable";
  const rawUnavailableReason = props.motionResult.reason ?? props.motionEstimate?.reason;
  const unavailableReason = rawUnavailableReason
    ? translateError(rawUnavailableReason)
    : t("studio.motion.unavailableFallback");

  return (
    <div className="studio-motion-panel">
      <div className="studio-panel-header">
        <h3 className="studio-panel-title">{t("studio.motion.panelTitle")}</h3>
        <span className="studio-panel-note">{t("studio.motion.panelSubtitle")}</span>
      </div>

      {!props.anchor && (
        <div className="studio-acc-item">
          <div className="studio-acc-body">{t("studio.motion.emptyAnchorHint")}</div>
        </div>
      )}

      <div className="studio-btn-row">
        {MOTION_MODE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={props.motionMode === opt.id ? "studio-btn primary" : "studio-btn"}
            onClick={() => props.onChangeMotionMode(opt.id)}
          >
            {t(MOTION_MODE_KEYS[opt.id])}
          </button>
        ))}
      </div>

      {frameCandidates.length > 0 && (
        <div className="studio-field-grid">
          <label className="studio-field full">
            <span>{t("studio.motion.startAssetLabel")}</span>
            <select
              className="studio-select"
              value={props.motionStartAssetId}
              onChange={(event) => props.onChangeStartAssetId(event.target.value)}
            >
              {frameCandidates.map((item) => (
                <option key={`start-${item.assetId}`} value={item.assetId}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {props.motionMode === "first_last_frame_turn" && (
            <label className="studio-field full">
              <span>{t("studio.motion.endAssetLabel")}</span>
              <select
                className="studio-select"
                value={props.motionEndAssetId}
                onChange={(event) => props.onChangeEndAssetId(event.target.value)}
              >
                <option value="">{t("studio.motion.endAssetUnset")}</option>
                {frameCandidates.map((item) => (
                  <option key={`end-${item.assetId}`} value={item.assetId}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      <div className="studio-pose-grid">
        {MOTION_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={
              props.motionPreset === preset.id ? "studio-pose-card active" : "studio-pose-card"
            }
            onClick={() => props.onChangeMotionPreset(preset.id)}
          >
            <div>
              <span className="studio-pose-card-title">
                {t(MOTION_PRESET_KEYS[preset.id].label)}
              </span>
              <span className="studio-pose-card-desc">{t(MOTION_PRESET_KEYS[preset.id].desc)}</span>
            </div>
          </button>
        ))}
      </div>

      <div className="studio-field-grid">
        <div className="studio-field">
          <span>{t("studio.motion.durationLabel")}</span>
          <div className="studio-btn-row">
            {([3, 5] as const).map((sec) => (
              <button
                key={sec}
                type="button"
                className={props.motionDurationSec === sec ? "studio-btn primary" : "studio-btn"}
                onClick={() => props.onChangeDurationSec(sec)}
              >
                {t("studio.motion.durationSec", { sec })}
              </button>
            ))}
          </div>
        </div>
        <label className="studio-field full">
          <span>{t("studio.motion.customNoteLabel")}</span>
          <input
            className="studio-input"
            value={props.customMotionNote}
            placeholder={t("studio.motion.customNotePlaceholder")}
            onChange={(event) => props.onChangeCustomMotionNote(event.target.value)}
          />
        </label>
      </div>

      {isUnavailable && (
        <div className="studio-acc-item" role="status">
          <div className="studio-acc-body">
            <strong>{t("studio.motion.unavailableTitle")}</strong>
            <div>{unavailableReason}</div>
          </div>
        </div>
      )}

      <div className="studio-estimate-bar">
        <span>
          {props.motionEstimate
            ? formatEstimateBadgeText(props.motionEstimate, undefined, locale)
            : t("studio.motion.estimateHint")}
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
          disabled={!props.anchor || props.estimatingMotion || props.creatingMotion}
          onClick={props.onEstimateMotion}
        >
          {props.estimatingMotion ? t("common.estimating") : t("studio.motion.estimateBtn")}
        </button>
        <button
          type="button"
          className="studio-btn primary"
          disabled={!props.anchor || props.creatingMotion}
          onClick={props.onCreateMotion}
        >
          {props.creatingMotion
            ? t("studio.motion.creatingBtn")
            : props.motionResult.status === "queued" || props.motionResult.status === "running"
              ? t("studio.motion.pollingBtn")
              : t("studio.motion.createBtn")}
        </button>
        {props.motionResult.status === "succeeded" && props.motionResult.url && (
          <button type="button" className="studio-btn" onClick={props.onViewMotionInStage}>
            {t("studio.motion.viewInStageBtn")}
          </button>
        )}
      </div>
    </div>
  );
}
