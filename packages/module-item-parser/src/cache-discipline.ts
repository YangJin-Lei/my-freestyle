import { createHash } from "node:crypto";
import type { FitFeedbackRecord, HistoryView, ProfileView, PurchaseRecord } from "@freestyle/sdk";

export const ADVISE_FIT_SYSTEM_PROMPT =
  "你是专业上衣合身顾问。请严格依据提供的身体数据、历史反馈与确定性尺码比对结果，输出 JSON：" +
  '{"verdict":"recommended|caution|not_recommended","recommendedSize":"可选","summary":"简明人话结论","riskPoints":{"chest":"可选","shoulder":"可选","length":"可选","general":["..."]},"pitfallTips":["..."]}。' +
  "禁止编造未提供的尺寸数字。";

function compareLex(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeNumber(value: number): number | undefined {
  if (!Number.isFinite(value)) {
    return undefined;
  }
  if (Object.is(value, -0) || value === 0) {
    return 0;
  }
  return Number.isInteger(value) ? value : Number(value.toFixed(6));
}

function canonicalizeValue(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "number") {
    return normalizeNumber(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    const normalizedItems: unknown[] = [];
    for (const item of value) {
      const normalized = canonicalizeValue(item);
      if (normalized !== undefined) {
        normalizedItems.push(normalized);
      }
    }
    return normalizedItems;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareLex)) {
      const normalized = canonicalizeValue(record[key]);
      if (normalized !== undefined) {
        sorted[key] = normalized;
      }
    }
    return sorted;
  }
  return undefined;
}

/**
 * 确定性规范化 JSON 序列化：
 * - 递归按字典序排序所有对象键；
 * - 剔除 undefined / null / 空白字符串等噪声字段（保留 0 与 false）；
 * - 统一浮点精度与 -0 规范化，保证同义对象输出完全一致字节流。
 */
export function canonicalJsonStringify(value: unknown): string {
  const normalized = canonicalizeValue(value);
  return JSON.stringify(normalized === undefined ? null : normalized);
}

type TimestampedPurchase = PurchaseRecord & { readonly createdAt?: string };
type TimestampedFeedback = FitFeedbackRecord & { readonly createdAt?: string };

interface AppendOnlyHistoryEntry {
  readonly kind: "feedback" | "purchase";
  readonly at: string;
  readonly id: string;
  readonly payload: Record<string, unknown>;
}

function extractStableProfile(profile: ProfileView): Record<string, unknown> {
  const stable: Record<string, unknown> = {};
  if (profile.body) {
    stable.body = {
      heightCm: profile.body.heightCm,
      weightKg: profile.body.weightKg,
      chestCm: profile.body.chestCm,
      waistCm: profile.body.waistCm,
      hipCm: profile.body.hipCm,
      shoulderWidthCm: profile.body.shoulderWidthCm,
    };
  }
  if (profile.head_face) {
    stable.head_face = {
      faceShape: profile.head_face.faceShape,
      headCircumferenceCm: profile.head_face.headCircumferenceCm,
    };
  }
  return stable;
}

function toAppendOnlyEntries(history: HistoryView): AppendOnlyHistoryEntry[] {
  const entries: AppendOnlyHistoryEntry[] = [];

  for (const rawPurchase of history.purchases) {
    const purchase = rawPurchase as TimestampedPurchase;
    const at = purchase.createdAt ?? purchase.purchasedAt;
    entries.push({
      kind: "purchase",
      at,
      id: purchase.id,
      payload: {
        kind: "purchase",
        at,
        id: purchase.id,
        offerId: purchase.offerId,
        category: purchase.category,
        title: purchase.title,
        brand: purchase.brand,
        purchasedAt: purchase.purchasedAt,
        price: purchase.price,
        sizeLabel: purchase.sizeLabel,
        source: purchase.source,
      },
    });
  }

  for (const rawFeedback of history.feedback) {
    const feedback = rawFeedback as TimestampedFeedback;
    const at = feedback.createdAt ?? feedback.recordedAt;
    entries.push({
      kind: "feedback",
      at,
      id: feedback.id,
      payload: {
        kind: "feedback",
        at,
        id: feedback.id,
        purchaseId: feedback.purchaseId,
        category: feedback.category,
        offerId: feedback.offerId,
        brand: feedback.brand,
        shop: feedback.shop,
        feedback: feedback.feedback,
        comment: feedback.comment,
        recordedAt: feedback.recordedAt,
      },
    });
  }

  entries.sort((left, right) => {
    const byTime = compareLex(left.at, right.at);
    if (byTime !== 0) {
      return byTime;
    }
    const byId = compareLex(left.id, right.id);
    if (byId !== 0) {
      return byId;
    }
    return compareLex(left.kind, right.kind);
  });

  return entries;
}

export interface StableUserPrefix {
  readonly systemPrompt: string;
  readonly userContextMessage: string;
  readonly prefixHash: string;
  readonly derivedPromptCacheKey: string;
}

/**
 * 构建字节级稳定的静态前缀（System + 用户稳定档案与 Append-Only 历史记录）。
 * 严禁在前缀中包含当前日期、随机 UUID、updatedAt 或未排序对象键。
 */
export function buildStableUserPrefix(
  profile: ProfileView,
  history: HistoryView,
): StableUserPrefix {
  const stableProfile = extractStableProfile(profile);
  const historyEntries = toAppendOnlyEntries(history);
  const lines = [
    "[PROFILE]",
    canonicalJsonStringify(stableProfile),
    "[HISTORY_APPEND_ONLY]",
    ...historyEntries.map((entry) => canonicalJsonStringify(entry.payload)),
  ];
  const userContextMessage = lines.join("\n");
  const prefixHash = createHash("sha256")
    .update(`${ADVISE_FIT_SYSTEM_PROMPT}\n${userContextMessage}`)
    .digest("hex");

  return {
    systemPrompt: ADVISE_FIT_SYSTEM_PROMPT,
    userContextMessage,
    prefixHash,
    derivedPromptCacheKey: `freestyle:fit:${prefixHash.slice(0, 16)}`,
  };
}
