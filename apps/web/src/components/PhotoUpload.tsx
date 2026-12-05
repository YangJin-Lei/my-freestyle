import { useRef, useState } from "react";
import { messageOf } from "../api";
import { savePhoto } from "../lib/photoStore";
import { usePhotoUrl } from "../lib/useObjectUrl";

export function PhotoUpload(props: {
  label: string;
  hint?: string;
  photoId?: string;
  compact?: boolean;
  onChange: (photoId: string | undefined) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const url = usePhotoUrl(props.photoId);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  const handleFile = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setStatus("请选择图片文件");
      return;
    }
    setPending(true);
    setStatus("");
    try {
      const id = await savePhoto(file, "upload");
      props.onChange(id);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  };

  return (
    <div className={props.compact ? "photo-field compact" : "photo-field"}>
      <div className="photo-frame">
        {url ? (
          <img src={url} alt={props.label} />
        ) : (
          <span className="photo-placeholder">未选择</span>
        )}
      </div>
      <div className="photo-actions">
        <span className="photo-label">{props.label}</span>
        <span className="photo-buttons">
          <button
            type="button"
            className="button secondary"
            onClick={() => inputRef.current?.click()}
            disabled={pending}
          >
            {pending ? "处理中…" : url ? "更换" : "选择图片"}
          </button>
          {props.photoId && (
            <button type="button" className="link-button" onClick={() => props.onChange(undefined)}>
              移除
            </button>
          )}
        </span>
      </div>
      {props.hint && <p className="hint">{props.hint}</p>}
      {status && <p className="error">{status}</p>}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => void handleFile(event.target.files?.[0])}
      />
    </div>
  );
}
