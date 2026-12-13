import { useEffect, useState } from "react";
import {
  CROWN_HEIGHTS,
  callCapability,
  FACE_SHAPES,
  type FitAdvice,
  generatePreview,
  getPreviewStatus,
  HAIR_DENSITIES,
  HAIR_LINES,
  HAIR_TEXTURES,
  type HeadFaceDomain,
  type MirrorPreviewStatus,
  messageOf,
  type ProfileView,
} from "../../api";
import { FitAdviceView } from "../../components/FitAdviceView";
import { PhotoUpload } from "../../components/PhotoUpload";
import { PreviewImage } from "../../components/PreviewImage";
import { composePairPreview } from "../../lib/composeImage";
import { DEFAULT_PORTRAIT_KEY, getSetting, savePhoto } from "../../lib/photoStore";
import { saveGeneratedImage, uploadPhotoAsset } from "../../lib/preview";

export function HairPage() {
  const [portraitId, setPortraitId] = useState<string>();
  const [hairPhotoId, setHairPhotoId] = useState<string>();
  const [generatedId, setGeneratedId] = useState<string>();
  const [headFace, setHeadFace] = useState<HeadFaceDomain>();
  const [previewStatus, setPreviewStatus] = useState<MirrorPreviewStatus>();
  const [advice, setAdvice] = useState<FitAdvice | null>(null);
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

  const [styleFamily, setStyleFamily] = useState("");
  const [length, setLength] = useState("medium");
  const [bangsType, setBangsType] = useState("curtain");
  const [layering, setLayering] = useState("medium");
  const [volume, setVolume] = useState("natural");
  const [maintenanceDifficulty, setMaintenanceDifficulty] = useState("medium");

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
          setHeadFace(profile.head_face);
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

  const profileText = [
    headFace?.faceShape
      ? `脸型 ${FACE_SHAPES.find((shape) => shape.value === headFace.faceShape)?.label ?? headFace.faceShape}`
      : undefined,
    headFace?.hairDensity
      ? `发量 ${HAIR_DENSITIES.find((item) => item.value === headFace.hairDensity)?.label ?? headFace.hairDensity}`
      : undefined,
    headFace?.hairTexture
      ? `发质 ${HAIR_TEXTURES.find((item) => item.value === headFace.hairTexture)?.label ?? headFace.hairTexture}`
      : undefined,
    headFace?.hairline
      ? `发际线 ${HAIR_LINES.find((item) => item.value === headFace.hairline)?.label ?? headFace.hairline}`
      : undefined,
    headFace?.crownHeight
      ? `颅顶 ${CROWN_HEIGHTS.find((item) => item.value === headFace.crownHeight)?.label ?? headFace.crownHeight}`
      : undefined,
    headFace?.headCircumferenceCm ? `头围 ${headFace.headCircumferenceCm} cm` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  const evaluateHairFit = async () => {
    const title = styleFamily.trim() || "目标发型";
    const offer = {
      kind: "service",
      id: `hair-${Date.now()}`,
      category: "hair",
      title,
      images: [],
      attributes: {
        length,
        hasBangs: bangsType !== "none",
        bangsType,
        layering,
        volume,
        maintenanceDifficulty,
        ...(styleFamily.trim() ? { styleFamily: styleFamily.trim() } : {}),
      },
    };
    const result = await callCapability<FitAdvice>("fit.recommend", {
      category: "hair",
      offer,
    });
    setAdvice(result);
    return result;
  };

  const handleEvaluateOnly = async () => {
    setEvaluating(true);
    setStatus("");
    try {
      await evaluateHairFit();
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setEvaluating(false);
    }
  };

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
          notes: styleFamily.trim() || undefined,
        });

        if (result.status === "succeeded") {
          setGeneratedId(await saveGeneratedImage(result.url));
          setNotice(
            result.cached
              ? `已免费复用本地缓存（${result.label ?? result.provider}）`
              : `已由 ${result.label ?? result.provider} 生成`,
          );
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

      await evaluateHairFit().catch(() => undefined);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="section workbench-page">
      <div className="workbench-head">
        <div>
          <h2>发型评估</h2>
          {profileText ? (
            <p className="hint">{profileText}</p>
          ) : (
            <p className="hint">
              尚未完善头脸档案，可前往{" "}
              <a className="text-link" href="#/profile">
                个人中心
              </a>{" "}
              填写脸型、发量、发质与发际线。
            </p>
          )}
        </div>
      </div>

      <div className="workbench-2col">
        <div className="workbench-left">
          <div className="panel-card">
            <div className="panel-card-head">
              <h3>参考图对比</h3>
              <span className="hint">紧凑双图框 · 首屏直达操作</span>
            </div>
            <div className="photo-grid photo-grid-compact">
              <PhotoUpload label="本人照片" photoId={portraitId} onChange={setPortraitId} />
              <PhotoUpload label="发型参考" photoId={hairPhotoId} onChange={setHairPhotoId} />
            </div>
          </div>

          {generatedId && (
            <div className="panel-card">
              <div className="panel-card-head">
                <h3>发型示意结果</h3>
              </div>
              <PreviewImage photoId={generatedId} alt="发型示意" />
            </div>
          )}
        </div>

        <div className="workbench-right">
          <div className="panel-card">
            <div className="panel-card-head">
              <h3>发型结构参数</h3>
              <span className="hint">匹配脸型 / 发质 / 颅顶条件</span>
            </div>

            <div className="compact-info-grid">
              <label className="compact-field span-2">
                <span>目标发型名称</span>
                <input
                  value={styleFamily}
                  placeholder="如：八字刘海锁骨发 / 法式波波头"
                  onChange={(event) => setStyleFamily(event.target.value)}
                />
              </label>
              <label className="compact-field">
                <span>长度</span>
                <select value={length} onChange={(event) => setLength(event.target.value)}>
                  <option value="short">短发</option>
                  <option value="medium">中长发</option>
                  <option value="long">长发</option>
                </select>
              </label>
              <label className="compact-field">
                <span>刘海</span>
                <select value={bangsType} onChange={(event) => setBangsType(event.target.value)}>
                  <option value="none">无刘海</option>
                  <option value="air">空气刘海</option>
                  <option value="curtain">八字刘海</option>
                  <option value="french">法式刘海</option>
                  <option value="side">斜刘海</option>
                  <option value="blunt">齐刘海</option>
                  <option value="choppy">碎刘海</option>
                </select>
              </label>
              <label className="compact-field">
                <span>层次</span>
                <select value={layering} onChange={(event) => setLayering(event.target.value)}>
                  <option value="none">一刀切/无层次</option>
                  <option value="low">低层次</option>
                  <option value="medium">中层次</option>
                  <option value="high">高层次</option>
                </select>
              </label>
              <label className="compact-field">
                <span>蓬松度</span>
                <select value={volume} onChange={(event) => setVolume(event.target.value)}>
                  <option value="sleek">贴顺</option>
                  <option value="natural">自然</option>
                  <option value="voluminous">高颅顶蓬松</option>
                </select>
              </label>
              <label className="compact-field span-2">
                <span>打理难度</span>
                <select
                  value={maintenanceDifficulty}
                  onChange={(event) => setMaintenanceDifficulty(event.target.value)}
                >
                  <option value="low">低（免打理）</option>
                  <option value="medium">中</option>
                  <option value="high">高（需卷吹）</option>
                </select>
              </label>
            </div>
          </div>

          <div className="workbench-sticky-bar">
            <div className="sticky-actions-row">
              <button
                type="button"
                className="button"
                onClick={() => void generate()}
                disabled={pending}
              >
                {pending ? "生成中…" : "生成发型示意"}
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => void handleEvaluateOnly()}
                disabled={evaluating}
              >
                {evaluating ? "评估中…" : "仅评估发型适配"}
              </button>
            </div>
            {status && <p className="error">{status}</p>}
            {notice && <p className="notice">{notice}</p>}
          </div>

          {advice && <FitAdviceView advice={advice} />}
        </div>
      </div>
    </section>
  );
}
