import { useEffect, useState } from "react";
import { getPhoto } from "./photoStore";

export function usePhotoUrl(photoId: string | undefined): string | undefined {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    setUrl(undefined);

    if (!photoId) {
      return () => undefined;
    }

    getPhoto(photoId)
      .then((record) => {
        if (!active || !record) {
          return;
        }
        objectUrl = URL.createObjectURL(record.blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [photoId]);

  return url;
}
