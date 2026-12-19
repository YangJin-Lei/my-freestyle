import {
  type CostRangeCny,
  downloadAsset,
  type MirrorPreviewStatus,
  type PreviewEstimate,
  type PreviewFailureDetail,
  uploadAsset,
} from "../api";
import { createTranslator, type Locale, translateErrorCode } from "./i18n";
import { getPhotoBlob, savePhoto } from "./photoStore";

export async function uploadPhotoAsset(photoId: string | undefined): Promise<string | undefined> {
  const blob = await getPhotoBlob(photoId);
  if (!blob) {
    return undefined;
  }
  return (await uploadAsset(blob, "photo.jpg")).id;
}

export async function saveGeneratedImage(url: string): Promise<string> {
  const blob = await downloadAsset(url);
  return await savePhoto(blob, "generated");
}

function formatCnyRange(range: CostRangeCny): string {
  return range.min === range.max
    ? `¥${range.min.toFixed(2)}`
    : `¥${range.min.toFixed(2)} ~ ¥${range.max.toFixed(2)}`;
}

export function formatPreviewFailureMessage(
  message?: string,
  error?: PreviewFailureDetail,
  locale: Locale = "zh-CN",
): string {
  const translated = translateErrorCode(
    {
      code: error?.code,
      message,
      status: error?.status,
      maxReferences: error?.maxReferences,
      actualReferences: error?.actualReferences,
    },
    locale,
  );
  if (translated) {
    return translated;
  }
  const trimmed = message?.trim();
  return trimmed || (error?.code ? `生图校验失败（${error.code}）` : "未知生图错误");
}

export function formatEstimateBadgeText(
  estimate: Omit<PreviewEstimate, "resolution"> | undefined,
  status?: MirrorPreviewStatus,
  locale: Locale = "zh-CN",
  options?: { readonly showReferenceHint?: boolean },
): string {
  const t = createTranslator(locale);
  if (estimate) {
    if (!estimate.configured) {
      return t("studio.estimate.unconfigured");
    }
    if (estimate.error) {
      return estimate.error.code === "reference_limit_exceeded" &&
        estimate.error.maxReferences !== undefined &&
        estimate.error.actualReferences !== undefined
        ? t("studio.estimate.refLimitExceeded", {
            actual: estimate.error.actualReferences,
            max: estimate.error.maxReferences,
          })
        : t("studio.estimate.preflightBlocked", { code: estimate.error.code });
    }
    if (estimate.cacheHit) {
      return t("studio.estimate.cacheHit");
    }
    if (estimate.estimatedCostCny) {
      const multi =
        options?.showReferenceHint !== false &&
        (estimate.costBreakdown?.referenceImageCount ?? 0) > 1
          ? t("studio.estimate.estimatedMulti")
          : "";
      const cny = formatCnyRange(estimate.estimatedCostCny);
      return t("studio.estimate.estimatedSingle", { range: cny, multi });
    }
    if (estimate.currencyDisplay) {
      return estimate.currencyDisplay;
    }
    if (estimate.estimatedCostUsd) {
      const { min, max } = estimate.estimatedCostUsd;
      const range = min === max ? `$${min.toFixed(3)}` : `$${min.toFixed(3)}~${max.toFixed(3)}`;
      return t("studio.estimate.estimatedSingle", { range, multi: "" });
    }
  }
  if (status?.configured) {
    if (status.estimatedCostCny) {
      return t("studio.estimate.referenceRange", {
        range: formatCnyRange(status.estimatedCostCny),
      });
    }
    if (status.currencyDisplay) {
      return status.currencyDisplay;
    }
    if (status.estimatedCostUsd) {
      const { min, max } = status.estimatedCostUsd;
      const range = min === max ? `$${min.toFixed(3)}` : `$${min.toFixed(3)}~${max.toFixed(3)}`;
      return t("studio.estimate.referenceRange", { range });
    }
  }
  return t("studio.estimate.unconfigured");
}

export function formatConfirmEstimateMessage(
  preflight: PreviewEstimate,
  forceRefresh: boolean,
  referenceCount?: number,
  locale: Locale = "zh-CN",
): string | undefined {
  const t = createTranslator(locale);
  if (preflight.cacheHit && !forceRefresh) {
    return t("studio.estimate.confirmCacheHit");
  }
  const refs = referenceCount ?? preflight.costBreakdown?.referenceImageCount ?? 0;
  const multiText =
    refs > 1 ? (locale === "en-US" ? `, ${refs} refs` : `，含 ${refs} 张参考图`) : "";
  if (preflight.estimatedCostCny) {
    return t("studio.estimate.confirmCny", {
      range: formatCnyRange(preflight.estimatedCostCny),
      width: preflight.resolution.width,
      height: preflight.resolution.height,
      multiText,
    });
  }
  if (preflight.estimatedCostUsd) {
    const range = `$${preflight.estimatedCostUsd.min.toFixed(3)} ~ $${preflight.estimatedCostUsd.max.toFixed(3)}`;
    return t("studio.estimate.confirmUsd", {
      range,
      width: preflight.resolution.width,
      height: preflight.resolution.height,
      multiText,
    });
  }
  return undefined;
}
