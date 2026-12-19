import type { PosePresetId, ProfileView } from "../../api";
import { type I18nKey, useI18n } from "../../lib/i18n";
import type { PhotoCameraMeta } from "../../lib/photoStore";
import {
  POSE_VIEWS,
  type StudioAnchorState,
  type StudioMotionResult,
  type StudioStageView,
  type StudioTabId,
} from "./types";

const POSE_SHORT_KEYS: Readonly<Record<PosePresetId, I18nKey>> = {
  ai_freestyle: "studio.poses.ai_freestyle.label",
  natural_candid: "studio.poses.natural_candid.shortLabel",
  three_quarter_turn: "studio.poses.three_quarter_turn.shortLabel",
  hands_in_pockets: "studio.poses.hands_in_pockets.shortLabel",
  walking_stride: "studio.poses.walking_stride.shortLabel",
  slight_lean: "studio.poses.slight_lean.shortLabel",
  back_three_quarter: "studio.poses.back_three_quarter.shortLabel",
};

export interface StudioLeftRailProps {
  readonly profile?: ProfileView;
  readonly subjectPhotoUrl?: string;
  readonly cameraMeta: PhotoCameraMeta;
  readonly estimatedDistanceCm?: number;
  readonly activeTab: StudioTabId;
  readonly onSelectTab: (tab: StudioTabId) => void;
  readonly anchor?: StudioAnchorState;
  readonly derivedPoses: Partial<Record<PosePresetId, { readonly assetId: string }>>;
  readonly motionResult?: StudioMotionResult;
  readonly stageView: StudioStageView;
  readonly onSelectView: (view: StudioStageView) => void;
  readonly onJumpToPosePreset: (preset: PosePresetId) => void;
  readonly onJumpToMotion: () => void;
}

function cameraShortLabel(
  meta: PhotoCameraMeta,
  t: (key: I18nKey, params?: Record<string, string | number | boolean | undefined>) => string,
  estimatedDistanceCm?: number,
): string {
  if (meta.manualDistanceCm !== undefined) {
    return t("studio.leftRail.cameraMeters", { meters: (meta.manualDistanceCm / 100).toFixed(1) });
  }
  if (meta.exif?.focalLength35mm) {
    return estimatedDistanceCm
      ? t("studio.leftRail.cameraFocalMeters", {
          focal: Math.round(meta.exif.focalLength35mm),
          meters: (estimatedDistanceCm / 100).toFixed(1),
        })
      : t("studio.leftRail.cameraFocal", { focal: Math.round(meta.exif.focalLength35mm) });
  }
  if (meta.distancePreset === "close_mirror") return t("studio.leftRail.cameraClose");
  if (meta.distancePreset === "far_telephoto") return t("studio.leftRail.cameraTelephoto");
  return t("studio.leftRail.cameraStandard");
}

function RailGlyph({ kind }: { kind: StudioTabId }) {
  switch (kind) {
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
          <circle cx="12" cy="8" r="3.5" />
          <path d="M5 20a7 7 0 0 1 14 0" />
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

export function StudioLeftRail(props: StudioLeftRailProps) {
  const { t } = useI18n();
  const body = props.profile?.body;
  const derivedCount = POSE_VIEWS.filter((p) => Boolean(props.derivedPoses[p.id])).length;

  return (
    <aside className="studio-left-rail">
      <div className="studio-glass studio-profile-card">
        <div className="studio-avatar-thumb">
          {props.subjectPhotoUrl ? (
            <img src={props.subjectPhotoUrl} alt={t("studio.leftRail.subjectAvatarAlt")} />
          ) : (
            <span className="studio-avatar-empty">{t("common.noImage")}</span>
          )}
        </div>
        <div className="studio-profile-meta">
          <p className="studio-profile-title">{t("studio.leftRail.profileTitle")}</p>
          <div className="studio-profile-meta-line">
            <span>
              {body?.heightCm
                ? t("studio.leftRail.heightUnit", { height: body.heightCm })
                : t("studio.leftRail.defaultHeight")}
            </span>
            {body?.weightKg && (
              <span>{t("studio.leftRail.weightUnit", { weight: body.weightKg })}</span>
            )}
            <span>· {cameraShortLabel(props.cameraMeta, t, props.estimatedDistanceCm)}</span>
          </div>
        </div>
      </div>

      {/* VELL 风格紧凑窄条左侧菜单（不遮挡大片 Loft 落地窗景） */}
      <nav
        className="studio-glass studio-side-menu"
        aria-label={t("studio.leftRail.workflowAriaLabel")}
      >
        {(
          [
            { id: "calibration", label: t("studio.leftRail.navCalibration") },
            { id: "apparel", label: t("studio.leftRail.navApparel") },
            { id: "outfit", label: t("studio.leftRail.navOutfit") },
            {
              id: "poses",
              label:
                derivedCount > 0
                  ? t("studio.leftRail.navPosesCount", { count: derivedCount })
                  : t("studio.leftRail.navPoses"),
            },
            {
              id: "motion",
              label:
                props.motionResult?.status === "succeeded"
                  ? t("studio.leftRail.navMotionDone")
                  : t("studio.leftRail.navMotion"),
            },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            className={props.activeTab === item.id ? "studio-side-btn active" : "studio-side-btn"}
            onClick={() => {
              if (item.id === "motion") {
                if (props.motionResult?.status === "succeeded" && props.motionResult.url) {
                  props.onSelectView("motion");
                }
                props.onJumpToMotion();
              } else {
                props.onSelectTab(item.id);
              }
            }}
          >
            <RailGlyph kind={item.id} />
            <span>{item.label}</span>
          </button>
        ))}

        <div className="studio-side-divider" />

        <button
          type="button"
          className={props.stageView === "subject" ? "studio-side-btn active" : "studio-side-btn"}
          disabled={!props.subjectPhotoUrl}
          onClick={() => props.onSelectView("subject")}
        >
          <span className="studio-side-dot" />
          <span>{t("studio.leftRail.viewSubject")}</span>
        </button>

        {props.anchor && (
          <button
            type="button"
            className={props.stageView === "anchor" ? "studio-side-btn active" : "studio-side-btn"}
            onClick={() => props.onSelectView("anchor")}
          >
            <span className="studio-side-dot lit" />
            <span>{t("studio.leftRail.viewAnchor")}</span>
          </button>
        )}

        {POSE_VIEWS.filter((p) => Boolean(props.derivedPoses[p.id])).map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={props.stageView === preset.id ? "studio-side-btn active" : "studio-side-btn"}
            onClick={() => props.onSelectView(preset.id)}
          >
            <span className="studio-side-dot lit" />
            <span>{t(POSE_SHORT_KEYS[preset.id])}</span>
          </button>
        ))}
      </nav>
    </aside>
  );
}
