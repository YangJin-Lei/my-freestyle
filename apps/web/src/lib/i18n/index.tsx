import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { enUS } from "./en-US";
import { translateErrorCode } from "./errorCodes";
import {
  type ErrorTranslateInput,
  type I18nContextValue,
  type I18nDictionary,
  type I18nKey,
  LOCALE_STORAGE_KEY,
  type Locale,
  type TranslationParams,
} from "./types";
import { zhCN } from "./zh-CN";

export { enUS } from "./en-US";
export { ERROR_CODE_MESSAGES, KNOWN_ERROR_CODES, translateErrorCode } from "./errorCodes";
export {
  type ErrorTranslateInput,
  type ErrorTranslateInputObject,
  type I18nContextValue,
  type I18nDictionary,
  type I18nKey,
  LOCALE_STORAGE_KEY,
  type Locale,
  type LocaleTheme,
  type TranslationParams,
} from "./types";
export { zhCN } from "./zh-CN";

const DICTIONARIES: Readonly<Record<Locale, I18nDictionary>> = {
  "zh-CN": zhCN,
  "en-US": enUS,
};

export function normalizeLocale(raw: string | null | undefined): Locale | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "zh-cn" || trimmed.startsWith("zh")) {
    return "zh-CN";
  }
  if (trimmed === "en-us" || trimmed.startsWith("en")) {
    return "en-US";
  }
  return undefined;
}

export function detectInitialLocale(override?: Locale): Locale {
  if (override === "zh-CN" || override === "en-US") {
    return override;
  }
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (stored === "zh-CN" || stored === "en-US") {
        return stored;
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }
  if (typeof navigator !== "undefined") {
    const candidates = [
      ...(Array.isArray(navigator.languages) ? navigator.languages : []),
      navigator.language,
    ];
    for (const candidate of candidates) {
      const normalized = normalizeLocale(candidate);
      if (normalized) {
        return normalized;
      }
    }
  }
  return "zh-CN";
}

export function persistLocale(locale: Locale): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage write errors
    }
  }
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export function interpolateMessage(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  let result = template;
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) {
      continue;
    }
    result = result.replaceAll(`{${key}}`, String(value));
  }
  return result;
}

export function createTranslator(locale: Locale) {
  const dict = DICTIONARIES[locale] ?? zhCN;
  return (key: I18nKey, params?: TranslationParams): string => {
    const template = dict[key] ?? zhCN[key] ?? String(key);
    return interpolateMessage(template, params);
  };
}

const DEFAULT_LOCALE: Locale = "zh-CN";

const DEFAULT_CONTEXT: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  setLocale: (next) => {
    persistLocale(next);
  },
  toggleLocale: () => {
    persistLocale(DEFAULT_LOCALE === "zh-CN" ? "en-US" : "zh-CN");
  },
  t: createTranslator(DEFAULT_LOCALE),
  translateError: (error, fallback) => translateErrorCode(error, DEFAULT_LOCALE, fallback),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT);

export interface I18nProviderProps {
  readonly children?: ReactNode;
  readonly initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() => detectInitialLocale(initialLocale));

  useEffect(() => {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    persistLocale(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === "zh-CN" ? "en-US" : "zh-CN";
      persistLocale(next);
      return next;
    });
  }, []);

  const t = useMemo(() => createTranslator(locale), [locale]);

  const translateError = useCallback(
    (error: ErrorTranslateInput, fallback?: string) => translateErrorCode(error, locale, fallback),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t,
      translateError,
    }),
    [locale, setLocale, toggleLocale, t, translateError],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
