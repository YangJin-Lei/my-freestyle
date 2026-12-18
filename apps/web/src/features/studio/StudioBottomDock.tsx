import { type I18nKey, useI18n } from "../../lib/i18n";
import type { StudioFraming } from "./types";

export interface StudioBottomDockProps {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly framing: StudioFraming;
  readonly onChangeFraming: (framing: StudioFraming) => void;
  readonly showGuides: boolean;
  readonly onToggleGuides: () => void;
  readonly overlayVisible: boolean;
  readonly overlayLayerCount: number;
  readonly onToggleOverlay: () => void;
  readonly compareOriginal: boolean;
  readonly onToggleCompare: () => void;
  readonly canCompare: boolean;
  readonly blendWhiteBackdrop: boolean;
  readonly onToggleBlendWhiteBackdrop: () => void;
  readonly canSaveLook: boolean;
  readonly savingLook: boolean;
  readonly onSaveLook: () => void;
}

const FRAMING_OPTIONS: readonly { id: StudioFraming; labelKey: I18nKey }[] = [
  { id: "full", labelKey: "studio.dock.framingFull" },
  { id: "mid", labelKey: "studio.dock.framingMid" },
  { id: "detail", labelKey: "studio.dock.framingDetail" },
];

export function StudioBottomDock(props: StudioBottomDockProps) {
  const { t } = useI18n();
  return (
    <footer className="studio-bottom-layout">
      <div className="studio-bottom-spacer" aria-hidden="true" />

      <div className="studio-glass studio-bottom-ctrl">
        <button
          type="button"
          className="studio-ctrl-btn"
          disabled={!props.canUndo}
          title={t("studio.dock.undoTitle")}
          onClick={props.onUndo}
        >
          {t("studio.dock.undo")}
        </button>
        <button
          type="button"
          className="studio-ctrl-btn"
          disabled={!props.canRedo}
          title={t("studio.dock.redoTitle")}
          onClick={props.onRedo}
        >
          {t("studio.dock.redo")}
        </button>

        <div className="studio-seg" title={t("studio.dock.framingTitle")}>
          {FRAMING_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={props.framing === opt.id ? "studio-seg-btn active" : "studio-seg-btn"}
              onClick={() => props.onChangeFraming(opt.id)}
            >
              {t(opt.labelKey)}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={props.showGuides ? "studio-ctrl-btn active" : "studio-ctrl-btn"}
          onClick={props.onToggleGuides}
        >
          {t("studio.dock.guides")}
        </button>

        <button
          type="button"
          className={
            props.overlayVisible && props.overlayLayerCount > 0
              ? "studio-ctrl-btn active"
              : "studio-ctrl-btn"
          }
          onClick={props.onToggleOverlay}
        >
          {props.overlayLayerCount > 0
            ? `${t("studio.overlay.toggleDock")} (${props.overlayLayerCount})`
            : t("studio.overlay.toggleDock")}
        </button>

        <button
          type="button"
          className={props.compareOriginal ? "studio-ctrl-btn active" : "studio-ctrl-btn"}
          disabled={!props.canCompare}
          onClick={props.onToggleCompare}
        >
          {t("studio.dock.compare")}
        </button>

        <button
          type="button"
          className={props.blendWhiteBackdrop ? "studio-ctrl-btn active" : "studio-ctrl-btn"}
          onClick={props.onToggleBlendWhiteBackdrop}
          title={t("studio.dock.backdropTitle")}
        >
          {props.blendWhiteBackdrop
            ? t("studio.dock.blendBackdrop")
            : t("studio.dock.originalBackdrop")}
        </button>
      </div>

      <div className="studio-glass studio-save-wrap">
        <button
          type="button"
          className="studio-save-btn"
          disabled={!props.canSaveLook || props.savingLook}
          onClick={props.onSaveLook}
        >
          {props.savingLook ? t("studio.dock.savingToLibrary") : t("studio.dock.saveToLibrary")}
        </button>
      </div>
    </footer>
  );
}
