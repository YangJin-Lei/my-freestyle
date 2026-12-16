import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type I18nKey, useI18n } from "../../lib/i18n";
import { LocaleToggle } from "../../lib/i18n/LocaleToggle";
import { STUDIO_TABS, type StudioTabId, type StudioVariant } from "./types";

const TAB_LABEL_KEYS: Readonly<Record<StudioTabId, I18nKey>> = {
  calibration: "studio.nav.calibration",
  apparel: "studio.nav.apparel",
  outfit: "studio.nav.outfit",
  poses: "studio.nav.poses",
  motion: "studio.nav.motion",
};

export interface StudioTopBarProps {
  readonly activeTab: StudioTabId;
  readonly onSelectTab: (tab: StudioTabId) => void;
  readonly libraryOpen: boolean;
  readonly libraryCount: number;
  readonly onToggleLibrary: () => void;
  readonly outputsOpen: boolean;
  readonly unreadOutputsCount: number;
  readonly onOpenOutputs: () => void;
  readonly variant: StudioVariant;
  readonly onSwitchVariant: (variant: StudioVariant) => void;
}

export function StudioTopBar(props: StudioTopBarProps) {
  const { locale, t } = useI18n();
  const tabsRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Partial<Record<StudioTabId, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({
    left: 4,
    width: 88,
  });
  const [bump, setBump] = useState(false);
  const [outputsBump, setOutputsBump] = useState(false);
  const prevCountRef = useRef(props.libraryCount);
  const prevUnreadRef = useRef(props.unreadOutputsCount);

  useLayoutEffect(() => {
    // Re-measure capsule indicator whenever activeTab or locale text width changes
    void locale;
    const syncIndicator = () => {
      const container = tabsRef.current;
      const activeBtn = btnRefs.current[props.activeTab];
      if (!container || !activeBtn) {
        return;
      }
      setIndicator({
        left: activeBtn.offsetLeft,
        width: activeBtn.offsetWidth,
      });
    };
    syncIndicator();
    window.addEventListener("resize", syncIndicator);
    return () => window.removeEventListener("resize", syncIndicator);
  }, [props.activeTab, locale]);

  useEffect(() => {
    if (props.libraryCount !== prevCountRef.current) {
      prevCountRef.current = props.libraryCount;
      setBump(true);
      const timer = window.setTimeout(() => setBump(false), 400);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [props.libraryCount]);

  useEffect(() => {
    if (props.unreadOutputsCount !== prevUnreadRef.current) {
      prevUnreadRef.current = props.unreadOutputsCount;
      if (props.unreadOutputsCount > 0) {
        setOutputsBump(true);
        const timer = window.setTimeout(() => setOutputsBump(false), 400);
        return () => window.clearTimeout(timer);
      }
    }
    return undefined;
  }, [props.unreadOutputsCount]);

  return (
    <header className="studio-topbar">
      <div className="studio-brand">
        <span className="studio-brand-title">{t("studio.brand.name")}</span>
        <span className="studio-brand-sub">{t("studio.brand.vellSub")}</span>
      </div>

      <nav
        className="studio-tabs studio-glass"
        ref={tabsRef}
        aria-label={t("studio.nav.tabsAriaLabel")}
      >
        <div
          className="studio-pill-indicator"
          style={{
            transform: `translateX(${indicator.left}px)`,
            width: `${indicator.width}px`,
          }}
        />
        {STUDIO_TABS.map((tab) => (
          <button
            key={tab.id}
            ref={(el) => {
              btnRefs.current[tab.id] = el;
            }}
            type="button"
            className={props.activeTab === tab.id ? "studio-tab-btn active" : "studio-tab-btn"}
            onClick={() => props.onSelectTab(tab.id)}
          >
            {t(TAB_LABEL_KEYS[tab.id])}
          </button>
        ))}
      </nav>

      <div className="studio-top-actions">
        <LocaleToggle theme="vell" />
        <button
          type="button"
          className="studio-top-link"
          onClick={() => props.onSwitchVariant("b")}
          title={t("studio.nav.switchToMaisonTitle")}
        >
          <span>{t("studio.nav.switchToMaison")}</span>
        </button>
        <button
          type="button"
          className={props.outputsOpen ? "studio-top-link active" : "studio-top-link"}
          onClick={props.onOpenOutputs}
          title={t("studio.nav.galleryTitle")}
        >
          <span>{t("gallery.title")}</span>
          {props.unreadOutputsCount > 0 && (
            <span className={outputsBump ? "studio-badge unread bump" : "studio-badge unread"}>
              {props.unreadOutputsCount}
            </span>
          )}
        </button>
        <button
          type="button"
          className={props.libraryOpen ? "studio-top-link active" : "studio-top-link"}
          onClick={props.onToggleLibrary}
        >
          <span>{t("studio.nav.library")}</span>
          <span className={bump ? "studio-badge bump" : "studio-badge"}>{props.libraryCount}</span>
        </button>
        <a className="studio-top-link" href="#/apparel">
          {t("studio.nav.classicWorkbench")}
        </a>
        <a className="studio-top-link" href="#/settings">
          {t("studio.nav.settings")}
        </a>
      </div>
    </header>
  );
}
