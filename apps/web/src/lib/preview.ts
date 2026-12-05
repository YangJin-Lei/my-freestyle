import { downloadAsset, uploadAsset } from "../api";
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
