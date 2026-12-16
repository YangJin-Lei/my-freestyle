import type { zhCN } from "./zh-CN";

export type Locale = "zh-CN" | "en-US";

export const LOCALE_STORAGE_KEY = "my-freestyle.locale";

export type I18nKey = keyof typeof zhCN;

export type I18nDictionary = Readonly<Record<I18nKey, string>>;

export type TranslationParams = Readonly<Record<string, string | number | boolean | undefined>>;

export interface ErrorTranslateInputObject {
  readonly code?: string;
  readonly message?: string;
  readonly detail?: string;
  readonly status?: number;
  readonly maxReferences?: number;
  readonly actualReferences?: number;
}

export type ErrorTranslateInput = string | Error | ErrorTranslateInputObject | null | undefined;

export type LocaleTheme = "vell" | "maison" | "classic";

export interface I18nContextValue {
  readonly locale: Locale;
  readonly setLocale: (next: Locale) => void;
  readonly toggleLocale: () => void;
  readonly t: (key: I18nKey, params?: TranslationParams) => string;
  readonly translateError: (error: ErrorTranslateInput, fallback?: string) => string;
}
