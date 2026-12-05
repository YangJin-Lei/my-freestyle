export interface BodyDomain {
  heightCm: number;
  weightKg: number;
  chestCm?: number;
  waistCm?: number;
  hipCm?: number;
  shoulderWidthCm?: number;
}

export interface FootDomain {
  lengthMm: number;
  widthMm?: number;
  instepMm?: number;
}

export const FACE_SHAPES = [
  { value: "oval", label: "鹅蛋脸" },
  { value: "round", label: "圆脸" },
  { value: "square", label: "方脸" },
  { value: "heart", label: "心形脸" },
  { value: "long", label: "长脸" },
] as const;

export type FaceShape = (typeof FACE_SHAPES)[number]["value"];

export interface HeadFaceDomain {
  faceShape?: FaceShape;
  headCircumferenceCm?: number;
}

export interface ProfileView {
  body?: BodyDomain;
  foot?: FootDomain;
  head_face?: HeadFaceDomain;
  hand_wrist?: unknown;
}

export interface FitReason {
  code: string;
  message: string;
  detail?: unknown;
}

export interface FitResult {
  score: number;
  confidence: number;
  pick?: { kind: string; label: string; value: string };
  reasons: FitReason[];
}

export interface FitAdvice {
  category: string;
  offerId: string;
  generatedAt: string;
  result: FitResult;
}

export interface PurchaseRecord {
  id: string;
  offerId: string;
  category: string;
  purchasedAt: string;
  price?: { amount: number; currency: string };
  sizeLabel?: string;
  source: string;
}

export interface FitFeedbackRecord {
  id: string;
  purchaseId: string;
  category: string;
  offerId: string;
  brand?: string;
  shop?: string;
  feedback: string;
  comment?: string;
  recordedAt: string;
}

export interface HistoryView {
  purchases: PurchaseRecord[];
  feedback: FitFeedbackRecord[];
}

export async function callCapability<T>(id: string, input?: unknown): Promise<T> {
  const response = await fetch(`/api/capabilities/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input ?? {}),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { message?: string } | undefined;
    throw new Error(body?.message ?? `请求失败（HTTP ${response.status}）`);
  }
  return (await response.json()) as T;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}
