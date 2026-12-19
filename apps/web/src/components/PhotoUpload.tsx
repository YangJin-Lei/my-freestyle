import { useRef, useState } from "react";
import { messageOf } from "../api";
import { useI18n } from "../lib/i18n";
import { savePhoto } from "../lib/photoStore";
import { usePhotoUrl } from "../lib/useObjectUrl";

export function PhotoUpload(props: {
  label: string;
  photoId?: string;
  compact?: boolean;
  expandable?: boolean;
  onChange: (photoId: string | undefined) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const url = usePhotoUrl(props.photoId);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  const handleFile = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setStatus(t("item.import.invalid"));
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
    <div
      className={props.compact ? "photo-field compact" : "photo-field"}
      style={props.expandable ? { flexWrap: "wrap" } : undefined}
    >
      <div className="photo-frame">
        {url && props.expandable ? (
          <button
            type="button"
            aria-expanded={expanded}
            style={{
              padding: 0,
              border: 0,
              width: "100%",
              height: "100%",
              cursor: expanded ? "zoom-out" : "zoom-in",
            }}
            onClick={() => setExpanded(!expanded)}
          >
            <img src={url} alt={props.label} />
          </button>
        ) : url ? (
          <img src={url} alt={props.label} />
        ) : (
          <span className="photo-placeholder">{t("item.import.empty")}</span>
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
            {pending ? "…" : url ? t("item.import.change") : t("item.import.upload")}
          </button>
          {props.photoId && (
            <button type="button" className="link-button" onClick={() => props.onChange(undefined)}>
              {t("item.import.remove")}
            </button>
          )}
        </span>
      </div>
      {props.expandable && url && expanded && (
        <img src={url} alt={props.label} style={{ width: "100%" }} />
      )}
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
