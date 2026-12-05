import { useEffect, useState } from "react";
import { callCapability, FACE_SHAPES, messageOf, type ProfileView } from "../../api";
import { PhotoUpload } from "../../components/PhotoUpload";
import { PreviewImage } from "../../components/PreviewImage";
import { composePairPreview } from "../../lib/composeImage";
import { DEFAULT_PORTRAIT_KEY, getSetting, savePhoto } from "../../lib/photoStore";

export function HairPage() {
  const [portraitId, setPortraitId] = useState<string>();
  const [hairPhotoId, setHairPhotoId] = useState<string>();
  const [generatedId, setGeneratedId] = useState<string>();
  const [faceShape, setFaceShape] = useState<string>();
  const [headCircumference, setHeadCircumference] = useState<number>();
  const [status, setStatus] = useState("");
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
    return () => {
      cancelled = true;
    };
  }, []);

  const faceShapeLabel = FACE_SHAPES.find((shape) => shape.value === faceShape)?.label;

  const generate = async () => {
    if (!portraitId || !hairPhotoId) {
      setStatus("请先选择本人照片与发型参考照片");
      return;
    }
    setPending(true);
    setStatus("");
    try {
      const blob = await composePairPreview({
        title: "发型示意",
        note: "示意图（占位）：发型评估与真实合成待后端接入",
        backgroundPhotoId: portraitId,
        insetPhotoId: hairPhotoId,
        insetLabel: "发型参考",
      });
      setGeneratedId(await savePhoto(blob, "generated"));
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="section">
      <h2>发型评估</h2>
      <p className="hint">
        上传本人照片与发型参考，结合脸型与头围生成本地占位示意；真实发型评估与合成将在后端接入后完成。
      </p>
      <p className="hint">
        当前资料：{faceShapeLabel ?? "未选择脸型"}
        {headCircumference ? ` · 头围 ${headCircumference} cm` : ""}
        {!faceShape && (
          <>
            ，
            <a className="text-link" href="#/profile">
              前往个人中心补充
            </a>
          </>
        )}
      </p>

      <div className="photo-grid">
        <PhotoUpload
          label="本人照片"
          hint="正面、光线均匀"
          photoId={portraitId}
          onChange={setPortraitId}
        />
        <PhotoUpload
          label="发型参考"
          hint="目标发型正面或侧面照片"
          photoId={hairPhotoId}
          onChange={setHairPhotoId}
        />
      </div>

      <div className="actions">
        <button type="button" className="button" onClick={() => void generate()} disabled={pending}>
          {pending ? "生成中…" : "生成占位示意"}
        </button>
      </div>

      {status && <p className="error">{status}</p>}

      <PreviewImage
        photoId={generatedId}
        alt="发型占位示意"
        caption="示意图（占位）：未接入真实 AI 合成"
      />
    </section>
  );
}
