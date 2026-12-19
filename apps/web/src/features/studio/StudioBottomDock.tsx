import { useRef } from "react";
import { type I18nKey, useI18n } from "../../lib/i18n";
import type { StudioFraming } from "./types";

const LOCATIONS = ["coast", "alpine", "paris", "tokyo", "jiangnan"] as const;
const STUDIO = ["loft", "sunset", "dusk", "suite", "blinds", "rose", "pearl", "ink"] as const;
const BACKDROPS = [...LOCATIONS, ...STUDIO] as const;
export type Backdrop = (typeof BACKDROPS)[number];
const storageKey = "studio.vell.backdrop";

export function readBackdrop(): Backdrop {
  try {
    const stored = localStorage.getItem(storageKey);
    return BACKDROPS.find((item) => item === stored) ?? LOCATIONS[0];
  } catch {
    return LOCATIONS[0];
  }
}

export interface StudioBottomDockProps {
  readonly backdrop: Backdrop;
  readonly onBackdrop: (backdrop: Backdrop) => void;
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
  const gallery = useRef<HTMLDialogElement>(null);
  function choose(id: Backdrop) {
    props.onBackdrop(id);
    gallery.current?.close();
    try {
      localStorage.setItem(storageKey, id);
    } catch {
      /* Session-only preview. */
    }
  }
  function tile(id: Backdrop, compact: boolean) {
    const label = t(`studio.light.${id}`);
    return (
      <button
        key={id}
        type="button"
        className="studio-backdrop-tile"
        aria-label={label}
        title={label}
        aria-pressed={props.blendWhiteBackdrop && id === props.backdrop}
        onClick={() => choose(id)}
      >
        <span aria-hidden="true" data-backdrop={id} />
        {!compact && <strong>{label}</strong>}
      </button>
    );
  }
  return (
    <footer className="studio-bottom-layout">
      <div className="studio-glass studio-palette">
        <div className="studio-palette-label">
          <span>{t("studio.light.preview")}</span>
          <strong>
            {props.blendWhiteBackdrop
              ? t(`studio.light.${props.backdrop}`)
              : t("studio.dock.originalBackdrop")}
          </strong>
        </div>
        <div className="studio-swatches">
          {LOCATIONS.map((id) => tile(id, true))}
          <button
            type="button"
            className="studio-all-backdrops"
            aria-haspopup="dialog"
            onClick={() => gallery.current?.showModal()}
          >
            {t("studio.light.all", { count: BACKDROPS.length })}
          </button>
        </div>
        <dialog ref={gallery} className="studio-backdrop-gallery" aria-labelledby="backdrop-title">
          <header>
            <h2 id="backdrop-title">{t("studio.light.preview")}</h2>
            <button type="button" className="studio-chip" onClick={() => gallery.current?.close()}>
              {t("common.close")}
            </button>
          </header>
          <p>{t("studio.light.hint")}</p>
          <h3>{t("studio.light.outdoors")}</h3>
          <div className="studio-backdrop-grid">{LOCATIONS.map((id) => tile(id, false))}</div>
          <h3>{t("studio.light.indoors")}</h3>
          <div className="studio-backdrop-grid">{STUDIO.map((id) => tile(id, false))}</div>
        </dialog>
      </div>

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
          aria-pressed={props.blendWhiteBackdrop}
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
