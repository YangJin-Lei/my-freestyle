import { useEffect, useState } from "react";
import {
  callCapability,
  FACE_SHAPES,
  generatePreview,
  getPreviewStatus,
  messageOf,
  type PreviewStatus,
  type ProfileView,
} from "../../api";
import { PhotoUpload } from "../../components/PhotoUpload";
import { PreviewImage } from "../../components/PreviewImage";
import { composePairPreview } from "../../lib/composeImage";
import { DEFAULT_PORTRAIT_KEY, getSetting, savePhoto } from "../../lib/photoStore";
import { saveGeneratedImage, uploadPhotoAsset } from "../../lib/preview";

export function HairPage() {
  const [portraitId, setPortraitId] = useState<string>();
  const [hairPhotoId, setHairPhotoId] = useState<string>();
  const [generatedId, setGeneratedId] = useState<string>();
  const [faceShape, setFaceShape] = useState<string>();
  const [headCircumference, setHeadCircumference] = useState<number>();
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>();
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getSetting(DEFAULT_PORTRAIT_KEY)
      .then((id) => {
        if (!cancelled) {
          setPortraitId(id);
        }
      })
      .catch(() => undefined);
    callCapability<ProfileView>("profile.get", { domains: ["head_face"] })
      .then((profile) => {
        if (!cancelled) {
          setFaceShape(profile.head_face?.faceShape);
          setHeadCircumference(profile.head_face?.headCircumferenceCm);
        }
      })
      .catch(() => undefined);
    getPreviewStatus()
      .then((value) => {
        if (!cancelled) {
          setPreviewStatus(value);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const faceShapeLabel = FACE_SHAPES.find((shape) => shape.value === faceShape)?.label;
  const profileText = [
    faceShapeLabel ? `脸型 ${faceShapeLabel}` : undefined,
    headCircumference ? `头围 ${headCircumference} cm` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  const composePlaceholder = async () => {
    const blob = await composePairPreview({
      title: "发型示意",
      note: "示意图（占位）：真实发型合成待后端接入",
      backgroundPhotoId: portraitId,
      insetPhotoId: hairPhotoId,
      insetLabel: "发型参考",
    });
    setGeneratedId(await savePhoto(blob, "generated"));
  };

  const generate = async () => {
    if (!portraitId || !hairPhotoId) {
      setStatus("请先选择本人照片与发型参考照片");
      return;
    }
    setPending(true);
    setStatus("");
    setNotice("");
    try {
      let generated = false;

      if (previewStatus?.configured) {
        const subjectAssetId = await uploadPhotoAsset(portraitId);
        const hairAssetId = await uploadPhotoAsset(hairPhotoId);
        if (!subjectAssetId || !hairAssetId) {
          throw new Error("照片读取失败");
        }
        const result = await generatePreview({
          scene: "hair",
          subjectAssetId,
          referenceAssetIds: [hairAssetId],
        });

        if (result.status === "succeeded") {
          setGeneratedId(await saveGeneratedImage(result.url));
          setNotice(`已由 ${result.label ?? result.provider} 生成`);
          generated = true;
        } else if (result.status === "failed") {
          setStatus(`真实合成失败：${result.message}`);
        } else {
          setNotice("未配置生图服务，已生成本地占位。");
        }
      } else if (previewStatus) {
        setNotice("未配置生图服务，已生成本地占位。");
      }

      if (!generated && previewStatus?.configured !== true) {
        await composePlaceholder();
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="section">
      <h2>发型评估</h2>
      {profileText && <p className="status-text">{profileText}</p>}

      <div className="photo-grid">
        <PhotoUpload label="本人照片" photoId={portraitId} onChange={setPortraitId} />
        <PhotoUpload label="发型参考" photoId={hairPhotoId} onChange={setHairPhotoId} />
      </div>

      <div className="actions">
        <button type="button" className="button" onClick={() => void generate()} disabled={pending}>
          {pending ? "生成中…" : "生成发型示意"}
        </button>
      </div>

      {status && <p className="error">{status}</p>}
      {notice && <p className="notice">{notice}</p>}

      <PreviewImage photoId={generatedId} alt="发型示意" />
    </section>
  );
}
