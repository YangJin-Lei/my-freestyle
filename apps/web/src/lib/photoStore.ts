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
import { prepareImageBlob } from "./image";
import type { BodyPhotoAnchors } from "./proportion";

export const DEFAULT_PORTRAIT_KEY = "default-portrait";
export const DEFAULT_FULL_BODY_KEY = "default-full-body";

export interface StoredPhotoCalibration {
  readonly framing: "full_body" | "half_body";
  readonly anchors: BodyPhotoAnchors;
  readonly updatedAt: string;
}

function calibrationKey(photoId: string): string {
  return `calibration:${photoId}`;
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
}

export async function savePhoto(blob: Blob, role: PhotoRecord["role"] = "upload"): Promise<string> {
  const prepared = role === "upload" ? await prepareImageBlob(blob) : blob;
  const id = crypto.randomUUID();
  const record: PhotoRecord = {
    id,
    role,
    blob: prepared,
    mime: prepared.type || "image/jpeg",
    createdAt: new Date().toISOString(),
  };
  await putRecord("photos", record);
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
