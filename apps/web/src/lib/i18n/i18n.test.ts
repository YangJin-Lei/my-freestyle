import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createTranslator,
  detectInitialLocale,
  ERROR_CODE_MESSAGES,
  enUS,
  I18nProvider,
  KNOWN_ERROR_CODES,
  LOCALE_STORAGE_KEY,
  persistLocale,
  translateErrorCode,
  zhCN,
} from "./index";
import { LocaleToggle } from "./LocaleToggle";

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g);
  return matches ? [...matches].sort() : [];
}

describe("i18n dictionaries & symmetry", () => {
  it("zh-CN 与 en-US 词典键名集合 100% 对称、无空值且插值占位符一致", () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();

    expect(zhKeys.length).toBeGreaterThan(200);
    expect(enKeys).toEqual(zhKeys);

    for (const key of zhKeys as Array<keyof typeof zhCN>) {
      expect(zhCN[key].trim().length, `zhCN[${key}] should not be empty`).toBeGreaterThan(0);
      expect(enUS[key].trim().length, `enUS[${key}] should not be empty`).toBeGreaterThan(0);
      expect(extractPlaceholders(enUS[key]), `placeholder mismatch for key "${key}"`).toEqual(
        extractPlaceholders(zhCN[key]),
      );
    }
  });

  it("errorCodes 字典中英文 100% 对称且非空", () => {
    expect(KNOWN_ERROR_CODES.length).toBeGreaterThan(40);
    for (const code of KNOWN_ERROR_CODES) {
      const pair = ERROR_CODE_MESSAGES[code];
      expect(pair["zh-CN"].trim().length, `zh-CN missing for ${code}`).toBeGreaterThan(0);
      expect(pair["en-US"].trim().length, `en-US missing for ${code}`).toBeGreaterThan(0);
      expect(extractPlaceholders(pair["en-US"])).toEqual(extractPlaceholders(pair["zh-CN"]));
    }
  });
});

describe("i18n translator & interpolation", () => {
  it("支持双语切换与轻量插值替换", () => {
    const tZh = createTranslator("zh-CN");
    const tEn = createTranslator("en-US");

    expect(tZh("gallery.batchCount", { count: 2 })).toBe("共 2 批");
    expect(tEn("gallery.batchCount", { count: 2 })).toBe("2 batches");

    expect(tZh("studio.stage.lowResChip", { width: 320, height: 480 })).toBe(
      "320×480 · 低清提示 ⓘ",
    );
    expect(tEn("studio.stage.lowResChip", { width: 320, height: 480 })).toBe("320×480 · Low-Res ⓘ");
  });

  it("支持默认语言探测与 localStorage / document.documentElement.lang 同步", () => {
    const storageMap = new Map<string, string>();
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;

    try {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
          localStorage: {
            getItem: (key: string) => storageMap.get(key) ?? null,
            setItem: (key: string, value: string) => {
              storageMap.set(key, value);
            },
          },
        },
      });
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: {
          documentElement: { lang: "" },
        },
      });

      expect(detectInitialLocale()).toBe("zh-CN");
      persistLocale("en-US");
      expect(storageMap.get(LOCALE_STORAGE_KEY)).toBe("en-US");
      expect(globalThis.document.documentElement.lang).toBe("en-US");
      expect(detectInitialLocale()).toBe("en-US");
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      });
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }
  });
});

describe("errorCodes translation", () => {
  it("准确翻译后端高频错误码、嵌套 detail 与网络/确认令牌错误", () => {
    expect(translateErrorCode("preview_scene_preset_not_found", "zh-CN")).toContain("场景预设");
    expect(translateErrorCode("preview_scene_preset_not_found", "en-US")).toContain("scene preset");

    expect(
      translateErrorCode(
        { code: "reference_limit_exceeded", maxReferences: 3, actualReferences: 5 },
        "zh-CN",
      ),
    ).toContain("最多 3 张，当前 5 张");
    expect(
      translateErrorCode(
        { code: "reference_limit_exceeded", maxReferences: 3, actualReferences: 5 },
        "en-US",
      ),
    ).toContain("max 3, got 5");

    expect(translateErrorCode("motion_job_not_found", "zh-CN")).toContain("实况动图任务");
    expect(
      translateErrorCode("gemini_image_error:empty_response:only_thought_images", "zh-CN"),
    ).toContain("中间推理草图");
    expect(
      translateErrorCode("gemini_image_error:empty_response:only_thought_images", "en-US"),
    ).toContain("thought images");

    expect(translateErrorCode({ code: "confirmation_required", status: 403 }, "zh-CN")).toContain(
      "确认令牌",
    );
    expect(translateErrorCode(new Error("Failed to fetch"), "zh-CN")).toContain("网络连接失败");
    expect(translateErrorCode("backend_unreachable", "en-US")).toContain("Backend service");
  });
});

describe("I18nProvider & LocaleToggle SSR rendering", () => {
  it("在 vell / maison / classic 主题下正确渲染紧凑胶囊并反映当前语言", () => {
    const vellZh = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "zh-CN" },
        createElement(LocaleToggle, { theme: "vell" }),
      ),
    );
    expect(vellZh).toContain("locale-toggle theme-vell");
    expect(vellZh).toContain('data-locale="zh-CN"');
    expect(vellZh).toContain("中");
    expect(vellZh).toContain("EN");

    const maisonEn = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "en-US" },
        createElement(LocaleToggle, { theme: "maison" }),
      ),
    );
    expect(maisonEn).toContain("locale-toggle theme-maison");
    expect(maisonEn).toContain('data-locale="en-US"');

    const classicEn = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { initialLocale: "en-US" },
        createElement(LocaleToggle, { theme: "classic" }),
      ),
    );
    expect(classicEn).toContain("locale-toggle theme-classic");
  });
});
