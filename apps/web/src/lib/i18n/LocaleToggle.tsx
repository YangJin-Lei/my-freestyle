import "./LocaleToggle.css";
import { useI18n } from "./index";
import type { LocaleTheme } from "./types";

export interface LocaleToggleProps {
  readonly theme?: LocaleTheme;
  readonly className?: string;
}

export function LocaleToggle({ theme = "classic", className }: LocaleToggleProps) {
  const { locale, toggleLocale, t } = useI18n();
  const isZh = locale === "zh-CN";
  const nextTitle = isZh ? t("locale.switchToEn") : t("locale.switchToZh");
  const classes = ["locale-toggle", `theme-${theme}`, className ?? ""].filter(Boolean).join(" ");

  return (
    <button
      type="button"
      className={classes}
      onClick={toggleLocale}
      title={nextTitle}
      aria-label={`${t("locale.ariaLabel")}: ${nextTitle}`}
      data-locale={locale}
    >
      <span className={isZh ? "locale-toggle-item active" : "locale-toggle-item"}>
        {t("locale.zhShort")}
      </span>
      <span className="locale-toggle-sep" aria-hidden="true">
        /
      </span>
      <span className={!isZh ? "locale-toggle-item active" : "locale-toggle-item"}>
        {t("locale.enShort")}
      </span>
    </button>
  );
}
