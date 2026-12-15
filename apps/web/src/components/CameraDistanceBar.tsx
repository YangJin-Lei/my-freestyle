import { useId, useState } from "react";
import type { PhotoExifMetadata } from "../lib/exif";
import type { DistancePreset, PhotoCameraMeta } from "../lib/photoStore";

export interface CameraDistanceBarProps {
  readonly hasPhoto: boolean;
  readonly value: PhotoCameraMeta;
  readonly onChange: (next: PhotoCameraMeta) => void;
  /** Optional distance (meters) estimated from focal length + body height */
  readonly derivedDistanceM?: number;
  /** Optional pitch posture label (e.g. "轻微俯拍") */
  readonly pitchLabel?: string;
  readonly className?: string;
}

const PRESET_OPTIONS: ReadonlyArray<{
  readonly id: DistancePreset;
  readonly label: string;
  readonly defaultMeters: number;
}> = [
  { id: "close_mirror", label: "对镜近拍 ~1.5m", defaultMeters: 1.5 },
  { id: "standard", label: "常规全身 ~2.5m", defaultMeters: 2.5 },
  { id: "far_telephoto", label: "远景长焦 4m+", defaultMeters: 4.0 },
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
  className,
}: CameraDistanceBarProps) {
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
      <fieldset className="camera-bar-segments" aria-label="拍摄距离档位">
        {PRESET_OPTIONS.map((opt) => {
          const active = value.distancePreset === opt.id && value.manualDistanceCm === undefined;
          return (
            <button
              key={opt.id}
              type="button"
              className={`camera-bar-seg-btn${active ? " is-active" : ""}`}
              onClick={() => handleSelectPreset(opt.id)}
            >
              {opt.label}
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
          aria-label={value.isMirrorSelfie ? "人到镜面单程距离（米）" : "实际光学拍摄距离（米）"}
          value={
            value.manualDistanceCm !== undefined
              ? String(Math.round((value.manualDistanceCm / 100) * 100) / 100)
              : ""
          }
          onChange={(event) => handleMetersChange(event.target.value)}
        />
        <span className="camera-bar-meter-unit">
          {value.isMirrorSelfie ? "m（单程→光学×2）" : "m（实际光学距）"}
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
        <span>对镜自拍（输入单程距离，光程自动×2）</span>
      </label>
    </div>
  );

  const manualLabelText =
    value.manualDistanceCm !== undefined
      ? value.isMirrorSelfie
        ? `单程 ${(value.manualDistanceCm / 100).toFixed(1)}m · 实际光学光程约 ${((value.manualDistanceCm * 2) / 100).toFixed(1)}m`
        : `实际光学距离 ${(value.manualDistanceCm / 100).toFixed(1)}m`
      : undefined;

  return (
    <div className={className ? `camera-bar ${className}` : "camera-bar"}>
      {hasDetectedFocal || manualLabelText ? (
        <div className="camera-bar-exif-row">
          <span className="camera-bar-badge">
            {hasDetectedFocal
              ? `已识别镜头 ${focalLabel} · 光学估计约 ${effectiveDistanceM.toFixed(1)}m`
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
              {manualExpanded ? "收起微调" : "手动微调距离"}
            </button>
          )}
        </div>
      ) : null}

      {!hasDetectedFocal || manualExpanded ? renderManualControls() : null}
    </div>
  );
}
