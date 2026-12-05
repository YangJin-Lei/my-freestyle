import { usePhotoUrl } from "../lib/useObjectUrl";

export function PreviewImage(props: { photoId?: string; alt: string; caption?: string }) {
  const url = usePhotoUrl(props.photoId);
  if (!props.photoId) {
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
      {props.caption && <figcaption className="hint">{props.caption}</figcaption>}
    </figure>
  );
}
