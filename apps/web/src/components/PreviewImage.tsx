import { assetUrl } from "../api";
import { usePhotoUrl } from "../lib/useObjectUrl";

export function PreviewImage(props: { photoId?: string; assetId?: string; alt: string }) {
  const localUrl = usePhotoUrl(props.photoId);
  const url = localUrl ?? (props.assetId ? assetUrl(props.assetId) : undefined);
  if (!props.photoId && !props.assetId) {
    return null;
  }
  return (
    <figure className="preview-block">
      <div className="preview-frame">
        {url ? (
          <img src={url} alt={props.alt} />
        ) : (
          <span className="photo-placeholder">加载中…</span>
        )}
      </div>
    </figure>
  );
}
