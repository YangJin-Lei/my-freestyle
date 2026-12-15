import {
  type CostRangeCny,
  downloadAsset,
  type MirrorPreviewStatus,
  type PreviewEstimate,
  type PreviewFailureDetail,
  uploadAsset,
} from "../api";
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
): string {
  const trimmed = message?.trim();
  if (error?.code === "reference_limit_exceeded") {
    const fallback =
      error.maxReferences !== undefined && error.actualReferences !== undefined
        ? `参考图数量超出当前模型上限（最多 ${error.maxReferences} 张，当前 ${error.actualReferences} 张）。`
        : "参考图数量超出当前模型上限。";
    const base = trimmed || fallback;
    return `${base} 请减少参考图或切换支持更多参考图的模型后重试。`;
  }
  if (trimmed && error?.code && !trimmed.includes(error.code)) {
    return `${trimmed}（${error.code}）`;
  }
  return trimmed || (error?.code ? `生图校验失败（${error.code}）` : "未知生图错误");
}

export function formatEstimateBadgeText(
  estimate: PreviewEstimate | undefined,
  status?: MirrorPreviewStatus,
): string {
  if (estimate) {
    if (!estimate.configured) {
      return "未配置生图（本地示意）";
    }
    if (estimate.error) {
      return estimate.error.code === "reference_limit_exceeded" &&
        estimate.error.maxReferences !== undefined &&
        estimate.error.actualReferences !== undefined
        ? `参考图超限（${estimate.error.actualReferences}/${estimate.error.maxReferences} 张）`
        : `预检受阻（${estimate.error.code}）`;
    }
    if (estimate.cacheHit) {
      return "命中本地缓存 · ¥0.00";
    }
    if (estimate.estimatedCostCny) {
      const multi = (estimate.costBreakdown?.referenceImageCount ?? 0) > 1 ? "（含多图输入）" : "";
      const cny = formatCnyRange(estimate.estimatedCostCny);
      return estimate.estimatedCostCny.min === estimate.estimatedCostCny.max
        ? `预估约 ${cny}${multi}`
        : `预估 ${cny}${multi}`;
    }
    if (estimate.currencyDisplay) {
      return estimate.currencyDisplay;
    }
    if (estimate.estimatedCostUsd) {
      const { min, max } = estimate.estimatedCostUsd;
      const range = min === max ? `$${min.toFixed(3)}` : `$${min.toFixed(3)}~${max.toFixed(3)}`;
      return `预估 ${range}`;
    }
  }
  if (status?.configured) {
    if (status.estimatedCostCny) {
      return `参考 ${formatCnyRange(status.estimatedCostCny)}/次`;
    }
    if (status.currencyDisplay) {
      return status.currencyDisplay;
    }
    if (status.estimatedCostUsd) {
      const { min, max } = status.estimatedCostUsd;
      const range = min === max ? `$${min.toFixed(3)}` : `$${min.toFixed(3)}~${max.toFixed(3)}`;
      return `参考 ${range}/次`;
    }
  }
  return "未配置生图（本地示意）";
}

export function formatConfirmEstimateMessage(
  preflight: PreviewEstimate,
  forceRefresh: boolean,
  referenceCount?: number,
): string | undefined {
  if (preflight.cacheHit && !forceRefresh) {
    return "命中本地 Spec 缓存，本次将免费复用（¥0.00，不产生外部扣费）。确认继续？";
  }
  const refs = referenceCount ?? preflight.costBreakdown?.referenceImageCount ?? 0;
  const multiText = refs > 1 ? `，含 ${refs} 张参考图` : "";
  if (preflight.estimatedCostCny) {
    return `预估本次生图费用约 ${formatCnyRange(preflight.estimatedCostCny)}（${preflight.resolution.width}×${preflight.resolution.height}${multiText}）。确认调用生图服务？`;
  }
  if (preflight.estimatedCostUsd) {
    return `预估本次生图费用 $${preflight.estimatedCostUsd.min.toFixed(3)} ~ $${preflight.estimatedCostUsd.max.toFixed(3)} USD（${preflight.resolution.width}×${preflight.resolution.height}${multiText}）。确认调用生图服务？`;
  }
  return undefined;
}
