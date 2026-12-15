import {
  deleteRecord,
  getAllRecords,
  getRecord,
  type ItemRecord,
  type OutfitRecord,
  type PhotoRecord,
  putRecord,
  type SettingRecord,
} from "./db";
import { extractExifFromBlob, type PhotoExifMetadata } from "./exif";
import { prepareImageBlob } from "./image";
import type { BodyPhotoAnchors } from "./proportion";

export const DEFAULT_PORTRAIT_KEY = "default-portrait";
export const DEFAULT_FULL_BODY_KEY = "default-full-body";

export type DistancePreset = "close_mirror" | "standard" | "far_telephoto";

export interface PhotoCameraMeta {
  readonly exif?: PhotoExifMetadata;
  readonly distancePreset?: DistancePreset;
  readonly manualDistanceCm?: number;
  readonly isMirrorSelfie?: boolean;
  readonly updatedAt?: string;
}

export interface StoredPhotoCalibration {
  readonly framing: "full_body" | "half_body";
  readonly anchors: BodyPhotoAnchors;
  readonly camera?: PhotoCameraMeta;
  readonly updatedAt: string;
}

function calibrationKey(photoId: string): string {
  return `calibration:${photoId}`;
}

function cameraMetaKey(photoId: string): string {
  return `camera:${photoId}`;
}

export async function getPhotoCalibration(
  photoId: string | undefined,
): Promise<StoredPhotoCalibration | undefined> {
  if (!photoId) {
    return undefined;
  }
  const raw = await getSetting(calibrationKey(photoId));
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as StoredPhotoCalibration;
  } catch {
    return undefined;
  }
}

export async function savePhotoCalibration(
  photoId: string,
  calibration: StoredPhotoCalibration,
): Promise<void> {
  await setSetting(calibrationKey(photoId), JSON.stringify(calibration));
  if (calibration.camera) {
    await setSetting(cameraMetaKey(photoId), JSON.stringify(calibration.camera));
  }
}

export async function getPhotoCameraMeta(
  photoId: string | undefined,
): Promise<PhotoCameraMeta | undefined> {
  if (!photoId) {
    return undefined;
  }
  const raw = await getSetting(cameraMetaKey(photoId));
  if (raw) {
    try {
      return JSON.parse(raw) as PhotoCameraMeta;
    } catch {
      return undefined;
    }
  }
  const legacyCalibration = await getPhotoCalibration(photoId);
  return legacyCalibration?.camera;
}

export async function savePhotoCameraMeta(photoId: string, camera: PhotoCameraMeta): Promise<void> {
  const payload: PhotoCameraMeta = {
    ...camera,
    updatedAt: camera.updatedAt ?? new Date().toISOString(),
  };
  await setSetting(cameraMetaKey(photoId), JSON.stringify(payload));
  const existingCalibration = await getPhotoCalibration(photoId);
  if (existingCalibration) {
    await setSetting(
      calibrationKey(photoId),
      JSON.stringify({
        ...existingCalibration,
        camera: payload,
      } satisfies StoredPhotoCalibration),
    );
  }
}

export async function savePhoto(blob: Blob, role: PhotoRecord["role"] = "upload"): Promise<string> {
  const exif = role === "upload" ? await extractExifFromBlob(blob) : undefined;
  const prepared = role === "upload" ? await prepareImageBlob(blob) : blob;
  const id = crypto.randomUUID();
  const record: PhotoRecord = {
    id,
    role,
    blob: prepared,
    mime: prepared.type || blob.type || "image/jpeg",
    createdAt: new Date().toISOString(),
  };
  await putRecord("photos", record);
  if (exif) {
    const existingMeta = await getPhotoCameraMeta(id);
    await savePhotoCameraMeta(id, {
      ...existingMeta,
      exif,
    });
  }
  return id;
}

export async function getPhoto(id: string | undefined): Promise<PhotoRecord | undefined> {
  return id ? getRecord<PhotoRecord>("photos", id) : undefined;
}

export async function getPhotoBlob(photoId: string | undefined): Promise<Blob | undefined> {
  const record = await getPhoto(photoId);
  return record?.blob;
}

export async function getSetting(key: string): Promise<string | undefined> {
  const record = await getRecord<SettingRecord>("settings", key);
  return record?.value;
}

export async function setSetting(key: string, value: string | undefined): Promise<void> {
  if (value === undefined) {
    await deleteRecord("settings", key);
    return;
  }
  await putRecord("settings", { key, value } satisfies SettingRecord);
}

export async function listItems(): Promise<ItemRecord[]> {
  const items = await getAllRecords<ItemRecord>("items");
  return items.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export async function saveItem(item: ItemRecord): Promise<void> {
  await putRecord("items", item);
}

export async function deleteItem(id: string): Promise<void> {
  await deleteRecord("items", id);
}

export async function listOutfits(): Promise<OutfitRecord[]> {
  const outfits = await getAllRecords<OutfitRecord>("outfits");
  return outfits.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

export async function saveOutfit(outfit: OutfitRecord): Promise<void> {
  await putRecord("outfits", outfit);
}

export async function deleteOutfit(id: string): Promise<void> {
  const outfit = await getRecord<OutfitRecord>("outfits", id);
  await deleteRecord("outfits", id);
  if (outfit?.imageId) {
    await deleteRecord("photos", outfit.imageId);
  }
}
