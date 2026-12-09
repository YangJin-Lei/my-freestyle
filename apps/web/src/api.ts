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
  title?: string;
  brand?: string;
  purchasedAt: string;
  price?: { amount: number; currency: string };
  sizeLabel?: string;
  sizeAssetId?: string;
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

export interface AssetInfo {
  id: string;
  mime: string;
  bytes: number;
  sha256: string;
  createdAt: string;
  url: string;
}

export interface PreviewSizeRow {
  label: string;
  measurements: Record<string, number>;
}

export interface PreviewInput {
  scene: "apparel" | "hair" | "outfit";
  subjectAssetId: string;
  purchaseId?: string;
  referenceAssetIds?: string[];
  itemNames?: string[];
  itemCategories?: string[];
  title?: string;
  brand?: string;
  sizeLabel?: string;
  sizeChart?: PreviewSizeRow[];
  notes?: string;
}

export type PreviewResult =
  | {
      status: "succeeded";
      assetId: string;
      url: string;
      mime: string;
      provider: string;
      label?: string;
      prompt: string;
    }
  | { status: "unconfigured"; message: string }
  | { status: "failed"; message: string };

export interface PreviewStatus {
  configured: boolean;
  provider?: string;
  label?: string;
  model?: string;
  message?: string;
}

export type ProviderKind = "image" | "text" | "video";

export type ProviderFlavor = "openai" | "cloudflare";

export interface ProviderView {
  id: string;
  kind: ProviderKind;
  label: string;
  baseURL: string;
  model: string;
  flavor: ProviderFlavor;
  accountId?: string;
  mode: "generations" | "edits";
  referenceField: string;
  size?: string;
  sharedText: boolean;
  apiKeyEnv: string;
  keySource: "settings" | "env" | "none";
  keyMasked?: string;
  configured: boolean;
  source: "settings" | "config";
  editable: boolean;
  isDefault: boolean;
}

export interface SaveProviderInput {
  kind: ProviderKind;
  label: string;
  baseURL?: string;
  model: string;
  flavor?: ProviderFlavor;
  accountId?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  apiKeyEnv?: string;
  mode?: "generations" | "edits";
  size?: string;
  sharedText?: boolean;
  makeDefault?: boolean;
}

export interface ProviderTestResult {
  ok: boolean;
  message: string;
  status?: number;
  models?: string[];
}

async function requestSettings<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = (await response.json().catch(() => undefined)) as
    | { message?: string; error?: string; providers?: ProviderView[] }
    | undefined;
  if (!response.ok) {
    throw new Error(body?.message ?? body?.error ?? `请求失败（HTTP ${response.status}）`);
  }
  return body as T;
}

export async function listProviders(): Promise<ProviderView[]> {
  const body = await requestSettings<{ providers: ProviderView[] }>("/api/settings/providers");
  return body.providers ?? [];
}

export async function saveProvider(id: string, input: SaveProviderInput): Promise<ProviderView[]> {
  const body = await requestSettings<{ providers: ProviderView[] }>(
    `/api/settings/providers/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return body.providers ?? [];
}

export async function removeProvider(id: string): Promise<ProviderView[]> {
  const body = await requestSettings<{ providers: ProviderView[] }>(
    `/api/settings/providers/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  return body.providers ?? [];
}

export async function setDefaultProvider(
  kind: ProviderKind,
  id: string | undefined,
): Promise<ProviderView[]> {
  const body = await requestSettings<{ providers: ProviderView[] }>("/api/settings/default", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, id }),
  });
  return body.providers ?? [];
}

export async function testProvider(id: string): Promise<ProviderTestResult> {
  return await requestSettings<ProviderTestResult>(
    `/api/settings/providers/${encodeURIComponent(id)}/test`,
    { method: "POST" },
  );
}

export async function uploadAsset(blob: Blob, filename = "upload"): Promise<AssetInfo> {
  const body = new FormData();
  body.append("file", blob, filename);
  const response = await fetch("/api/assets", { method: "POST", body });
  if (!response.ok) {
    const detail = (await response.json().catch(() => undefined)) as
      | { message?: string; error?: string }
      | undefined;
    throw new Error(detail?.message ?? detail?.error ?? `上传失败（HTTP ${response.status}）`);
  }
  return (await response.json()) as AssetInfo;
}

export async function downloadAsset(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载生成图片失败（HTTP ${response.status}）`);
  }
  return await response.blob();
}

export async function getPreviewStatus(): Promise<PreviewStatus> {
  return await callCapability<PreviewStatus>("preview.status", {});
}

export async function requestConfirmation(capabilityId: string): Promise<string> {
  const response = await fetch("/api/confirmations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capabilityId }),
  });
  if (!response.ok) {
    throw new Error(`确认签发失败（HTTP ${response.status}）`);
  }
  const body = (await response.json()) as { token?: string };
  if (!body.token) {
    throw new Error("确认签发失败：未返回令牌");
  }
  return body.token;
}

export async function generatePreview(input: PreviewInput): Promise<PreviewResult> {
  if (!window.confirm("将调用生图服务（可能出网或产生费用）。确认继续？")) {
    throw new Error("已取消生成");
  }
  const confirmToken = await requestConfirmation("preview.generate");
  return await callCapability<PreviewResult>("preview.generate", { ...input, confirmToken });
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
