import { useId, useState } from "react";
import type { PhotoExifMetadata } from "../lib/exif";
import { type I18nKey, useI18n } from "../lib/i18n";
import type { DistancePreset, PhotoCameraMeta } from "../lib/photoStore";

export interface CameraDistanceBarProps {
  readonly hasPhoto: boolean;
  readonly value: PhotoCameraMeta;
  readonly onChange: (next: PhotoCameraMeta) => void;
  /** Optional distance (meters) estimated from focal length + body height */
  readonly derivedDistanceM?: number;
  /** Optional pitch posture label (e.g. "轻微俯拍") */
  readonly pitchLabel?: string;
  readonly theme?: "light" | "glass";
  readonly className?: string;
}

const PRESET_OPTIONS: ReadonlyArray<{
  readonly id: DistancePreset;
  readonly labelKey: I18nKey;
  readonly defaultMeters: number;
}> = [
  { id: "close_mirror", labelKey: "studio.camera.presetCloseMirror", defaultMeters: 1.5 },
  { id: "standard", labelKey: "studio.camera.presetStandard", defaultMeters: 2.5 },
  { id: "far_telephoto", labelKey: "studio.camera.presetFarTelephoto", defaultMeters: 4.0 },
];

function formatFocalLabel(exif: PhotoExifMetadata | undefined): string | undefined {
  if (!exif?.hasExif) {
    return undefined;
  }
  if (exif.focalLength35mm !== undefined) {
    return `${exif.focalLength35mm}mm`;
  }
  if (exif.focalLengthMm !== undefined) {
    return `${exif.focalLengthMm}mm`;
  }
  return undefined;
}

function estimateDefaultDistanceM(exif: PhotoExifMetadata | undefined): number {
  const focal = exif?.focalLength35mm;
  if (focal === undefined) {
    return 1.5;
  }
  if (focal <= 28) {
    return 1.5;
  }
  if (focal <= 45) {
    return 2.2;
  }
  return 3.5;
}

export function CameraDistanceBar({
  hasPhoto,
  value,
  onChange,
  derivedDistanceM,
  pitchLabel,
  theme = "light",
  className,
}: CameraDistanceBarProps) {
  const { t } = useI18n();
  const [manualExpanded, setManualExpanded] = useState(false);
  const meterInputId = useId();
  const mirrorCheckboxId = useId();

  if (!hasPhoto) {
    return null;
  }

  const focalLabel = formatFocalLabel(value.exif);
  const hasDetectedFocal = focalLabel !== undefined;
  const effectiveDistanceM =
    value.manualDistanceCm !== undefined
      ? Math.round((value.manualDistanceCm / 100) * 10) / 10
      : (derivedDistanceM ?? estimateDefaultDistanceM(value.exif));

  const handleSelectPreset = (preset: DistancePreset) => {
    onChange({
      ...value,
      distancePreset: preset,
      manualDistanceCm: undefined,
      isMirrorSelfie:
        preset === "close_mirror" ? (value.isMirrorSelfie ?? true) : value.isMirrorSelfie,
    });
  };

  const handleMetersChange = (raw: string) => {
    if (raw.trim() === "") {
      onChange({
        ...value,
        manualDistanceCm: undefined,
      });
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return;
    }
    const clampedCm = Math.round(Math.min(2000, Math.max(30, parsed * 100)));
    onChange({
      ...value,
      manualDistanceCm: clampedCm,
    });
  };

  const handleMirrorToggle = (checked: boolean) => {
    onChange({
      ...value,
      isMirrorSelfie: checked,
    });
  };

  const renderManualControls = () => (
    <div className="camera-bar-controls">
      <fieldset className="camera-bar-segments" aria-label={t("studio.camera.presetsAriaLabel")}>
        {PRESET_OPTIONS.map((opt) => {
          const active = value.distancePreset === opt.id && value.manualDistanceCm === undefined;
          return (
            <button
              key={opt.id}
              type="button"
              className={`camera-bar-seg-btn${active ? " is-active" : ""}`}
              onClick={() => handleSelectPreset(opt.id)}
            >
              {t(opt.labelKey)}
            </button>
          );
        })}
      </fieldset>

      <label className="camera-bar-meter-wrap" htmlFor={meterInputId}>
        <input
          id={meterInputId}
          type="number"
          step="0.1"
          min="0.3"
          max="20"
          inputMode="decimal"
          className="camera-bar-meter-input"
          placeholder={value.isMirrorSelfie ? "1.0" : "2.0"}
          aria-label={
            value.isMirrorSelfie
              ? t("studio.camera.meterAriaMirror")
              : t("studio.camera.meterAriaOptical")
          }
          value={
            value.manualDistanceCm !== undefined
              ? String(Math.round((value.manualDistanceCm / 100) * 100) / 100)
              : ""
          }
          onChange={(event) => handleMetersChange(event.target.value)}
        />
        <span className="camera-bar-meter-unit">
          {value.isMirrorSelfie ? t("studio.camera.unitMirror") : t("studio.camera.unitOptical")}
        </span>
      </label>

      <label className="camera-bar-mirror-check" htmlFor={mirrorCheckboxId}>
        <input
          id={mirrorCheckboxId}
          type="checkbox"
          className="camera-bar-checkbox"
          checked={Boolean(value.isMirrorSelfie)}
          onChange={(event) => handleMirrorToggle(event.target.checked)}
        />
        <span>{t("studio.camera.mirrorCheckbox")}</span>
      </label>
    </div>
  );

  const manualLabelText =
    value.manualDistanceCm !== undefined
      ? value.isMirrorSelfie
        ? t("studio.camera.manualMirrorLabel", {
            oneWay: (value.manualDistanceCm / 100).toFixed(1),
            optical: ((value.manualDistanceCm * 2) / 100).toFixed(1),
          })
        : t("studio.camera.manualOpticalLabel", {
            optical: (value.manualDistanceCm / 100).toFixed(1),
          })
      : undefined;

  const rootClasses = ["camera-bar", theme === "glass" ? "camera-bar-glass" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rootClasses}>
      {hasDetectedFocal || manualLabelText ? (
        <div className="camera-bar-exif-row">
          <span className="camera-bar-badge">
            {hasDetectedFocal
              ? t("studio.camera.detectedLensLabel", {
                  focal: focalLabel,
                  distance: effectiveDistanceM.toFixed(1),
                })
              : manualLabelText}
            {pitchLabel ? ` · ${pitchLabel}` : ""}
          </span>
          {hasDetectedFocal && (
            <button
              type="button"
              className="camera-bar-toggle-btn"
              aria-expanded={manualExpanded}
              onClick={() => setManualExpanded((prev) => !prev)}
            >
              {manualExpanded
                ? t("studio.camera.collapseFineTune")
                : t("studio.camera.expandFineTune")}
            </button>
          )}
        </div>
      ) : null}

      {!hasDetectedFocal || manualExpanded ? renderManualControls() : null}
    </div>
  );
}
