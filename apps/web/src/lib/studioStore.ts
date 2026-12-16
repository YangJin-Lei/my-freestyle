import type {
  ABMode,
  CompareGarmentSpec,
  EvaluatorStatus,
  GarmentSpecPayload,
  MotionMode,
  MotionPresetId,
  PosePresetId,
  PreferenceReasonCode,
  PreviewCandidateItem,
  PreviewProportionPayload,
} from "../api";

export interface StudioDerivedPoseRecord {
  readonly assetId: string;
  readonly localPhotoId?: string;
  readonly preserveBackground: boolean;
  readonly customPoseNote?: string;
  readonly createdAt: number;
}

export interface StudioLookItemSnapshot {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly assetId?: string;
  readonly lengthCm?: number;
  readonly chestCm?: number;
  readonly shoulderWidthCm?: number;
  readonly sleeveLengthCm?: number;
  readonly fit?: string;
  readonly fabric?: string;
  readonly selectedSize?: string;
}

export interface StudioLookRecord {
  readonly id: string;
  readonly title: string;
  readonly scene: "apparel" | "outfit";
  readonly subjectPhotoId: string;
  readonly subjectAssetId?: string;
  readonly anchorResultAssetId: string;
  readonly anchorLocalPhotoId?: string;
  readonly anchorProportion?: PreviewProportionPayload;
  readonly garmentSummary: string;
  readonly items: readonly StudioLookItemSnapshot[];
  readonly derivedPoses: Partial<Record<PosePresetId, StudioDerivedPoseRecord>>;
  readonly createdAt: number;
}

export type StudioOutputBatchStage = "apparel" | "outfit" | "pose" | "motion";

export type StudioOutputBatchStatus = "running" | "succeeded" | "failed" | "unavailable";

export interface StudioOutputBatchMeta {
  readonly scene?: "apparel" | "outfit";
  readonly abMode?: ABMode;
  readonly candidateCount?: 1 | 2;
  readonly category?: string;
  readonly subjectPhotoId?: string;
  readonly subjectAssetId?: string;
  readonly garmentSummary?: string;
  readonly posePreset?: PosePresetId;
  readonly scenePresetId?: string;
  readonly motionMode?: MotionMode;
  readonly motionPreset?: MotionPresetId;
  readonly durationSec?: 3 | 5;
  readonly jobId?: string;
  readonly mime?: string;
  readonly errorMessage?: string;
  readonly garmentSpec?: GarmentSpecPayload;
  readonly compareGarment?: CompareGarmentSpec;
  readonly providerLabel?: string;
  readonly cached?: boolean;
}

export interface StudioOutputBatchRecord {
  readonly batchId: string;
  readonly stage: StudioOutputBatchStage;
  readonly title: string;
  readonly createdAt: number;
  readonly status: StudioOutputBatchStatus;
  readonly progress?: number;
  readonly candidates: readonly PreviewCandidateItem[];
  readonly recommendedVariantIndex?: number;
  readonly evaluatorStatus?: EvaluatorStatus;
  readonly winnerAssetId?: string;
  readonly winnerReasons?: readonly PreferenceReasonCode[];
  readonly anchorProportion?: PreviewProportionPayload;
  readonly meta: StudioOutputBatchMeta;
}

const STUDIO_DB_NAME = "my-freestyle-studio";
const STUDIO_DB_VERSION = 2;
const STUDIO_LOOKS_STORE = "studio_looks";
const STUDIO_OUTPUT_BATCHES_STORE = "studio_output_batches";

let studioDbPromise: Promise<IDBDatabase> | undefined;

function openStudioDb(): Promise<IDBDatabase> {
  if (!studioDbPromise) {
    studioDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(STUDIO_DB_NAME, STUDIO_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STUDIO_LOOKS_STORE)) {
          db.createObjectStore(STUDIO_LOOKS_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STUDIO_OUTPUT_BATCHES_STORE)) {
          db.createObjectStore(STUDIO_OUTPUT_BATCHES_STORE, { keyPath: "batchId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("studio_indexeddb_open_failed"));
    });
  }
  return studioDbPromise;
}

export async function listStudioLooks(): Promise<StudioLookRecord[]> {
  const db = await openStudioDb();
  const records = await new Promise<StudioLookRecord[]>((resolve, reject) => {
    const transaction = db.transaction(STUDIO_LOOKS_STORE, "readonly");
    const request = transaction.objectStore(STUDIO_LOOKS_STORE).getAll();
    request.onsuccess = () => resolve((request.result as StudioLookRecord[]) ?? []);
    request.onerror = () => reject(request.error ?? new Error("studio_indexeddb_read_failed"));
  });
  return records.sort((left, right) => right.createdAt - left.createdAt);
}

export async function upsertStudioLook(record: StudioLookRecord): Promise<StudioLookRecord> {
  const db = await openStudioDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STUDIO_LOOKS_STORE, "readwrite");
    transaction.objectStore(STUDIO_LOOKS_STORE).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("studio_indexeddb_write_failed"));
  });
  return record;
}

export async function deleteStudioLook(id: string): Promise<void> {
  const db = await openStudioDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STUDIO_LOOKS_STORE, "readwrite");
    transaction.objectStore(STUDIO_LOOKS_STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("studio_indexeddb_delete_failed"));
  });
}

export function countDerivedPoses(record: StudioLookRecord): number {
  return Object.values(record.derivedPoses).filter(Boolean).length;
}

export async function listStudioOutputBatches(): Promise<StudioOutputBatchRecord[]> {
  const db = await openStudioDb();
  const records = await new Promise<StudioOutputBatchRecord[]>((resolve, reject) => {
    const transaction = db.transaction(STUDIO_OUTPUT_BATCHES_STORE, "readonly");
    const request = transaction.objectStore(STUDIO_OUTPUT_BATCHES_STORE).getAll();
    request.onsuccess = () => resolve((request.result as StudioOutputBatchRecord[]) ?? []);
    request.onerror = () => reject(request.error ?? new Error("studio_output_batches_read_failed"));
  });
  return records.sort((left, right) => right.createdAt - left.createdAt);
}

export async function upsertStudioOutputBatch(
  record: StudioOutputBatchRecord,
): Promise<StudioOutputBatchRecord> {
  const db = await openStudioDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STUDIO_OUTPUT_BATCHES_STORE, "readwrite");
    transaction.objectStore(STUDIO_OUTPUT_BATCHES_STORE).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("studio_output_batches_write_failed"));
  });
  return record;
}

export async function deleteStudioOutputBatch(batchId: string): Promise<void> {
  const db = await openStudioDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STUDIO_OUTPUT_BATCHES_STORE, "readwrite");
    transaction.objectStore(STUDIO_OUTPUT_BATCHES_STORE).delete(batchId);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("studio_output_batches_delete_failed"));
  });
}
