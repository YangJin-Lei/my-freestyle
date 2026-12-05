import { useEffect, useState } from "react";
import { callCapability, type FitAdvice, messageOf, type ProfileView } from "../../api";
import { FitAdviceView } from "../../components/FitAdviceView";
import { PhotoUpload } from "../../components/PhotoUpload";
import { PreviewImage } from "../../components/PreviewImage";
import {
  APPAREL_CHART_FIELDS,
  emptySizeRow,
  parseSizeChartRows,
  SizeChartEditor,
  type SizeChartRowInput,
} from "../../components/SizeChartEditor";
import { composePairPreview } from "../../lib/composeImage";
import { DEFAULT_PORTRAIT_KEY, getSetting, savePhoto } from "../../lib/photoStore";

export function ApparelPage() {
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [rows, setRows] = useState<SizeChartRowInput[]>([emptySizeRow()]);
  const [portraitId, setPortraitId] = useState<string>();
  const [sizePhotoId, setSizePhotoId] = useState<string>();
  const [generatedId, setGeneratedId] = useState<string>();
  const [advice, setAdvice] = useState<FitAdvice | null>(null);
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [hasBody, setHasBody] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getSetting(DEFAULT_PORTRAIT_KEY)
      .then((id) => {
        if (!cancelled) {
          setPortraitId(id);
        }
      })
      .catch(() => undefined);
    callCapability<ProfileView>("profile.get", { domains: ["body"] })
      .then((profile) => {
        if (!cancelled) {
          setHasBody(Boolean(profile.body));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasBody(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const generate = async () => {
    if (!portraitId || !sizePhotoId) {
      setStatus("请先选择本人照片与衣服尺码照片");
      return;
    }

    const sizeRows = parseSizeChartRows(rows, APPAREL_CHART_FIELDS);
    setPending(true);
    setStatus("");
    setNotice("");
    try {
      const blob = await composePairPreview({
        title: "衣服合身示意",
        note: "示意图（占位）：真实试穿合成待后端接入",
        backgroundPhotoId: portraitId,
        insetPhotoId: sizePhotoId,
        insetLabel: "衣服尺码",
      });
      setGeneratedId(await savePhoto(blob, "generated"));

      if (sizeRows.length > 0) {
        const offer = {
          kind: "product",
          id: `local-${Date.now()}`,
          category: "apparel",
          title: title.trim() || "本地商品",
          brand: brand.trim() || undefined,
          sizeChart: { unit: "cm", rows: sizeRows },
          images: [],
          attributes: {},
        };
        const result = await callCapability<FitAdvice>("fit.recommend", {
          category: "apparel",
          offer,
        });
        setAdvice(result);
      } else {
        setAdvice(null);
        setNotice("已生成占位示意；填写下方尺码表可同时得到真实尺码结论。");
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="section">
      <h2>衣服评估</h2>
      <p className="hint">
        上传衣服尺码照片与本人照片，结合个人身体数据生成合身示意与尺码建议；真实 AI
        试穿与提示词编排将在后端接入后完成。
      </p>

      {hasBody === false && (
        <p className="hint">
          还没有身体数据，先前往{" "}
          <a className="text-link" href="#/profile">
            个人中心
          </a>{" "}
          填写身高、体重与围度。
        </p>
      )}

      <div className="photo-grid">
        <PhotoUpload
          label="本人照片"
          hint="正面、光线均匀"
          photoId={portraitId}
          onChange={setPortraitId}
        />
        <PhotoUpload
          label="衣服尺码照片"
          hint="吊牌、尺码表或商品详情页"
          photoId={sizePhotoId}
          onChange={setSizePhotoId}
        />
      </div>

      <div className="controls">
        <label className="inline-field wide">
          <span>商品名称</span>
          <input
            value={title}
            placeholder="如：宽松棉质衬衫"
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label className="inline-field">
          <span>品牌</span>
          <input
            value={brand}
            placeholder="用于参考历史反馈"
            onChange={(event) => setBrand(event.target.value)}
          />
        </label>
      </div>

      <details className="details" open>
        <summary>精确尺码数据</summary>
        <p className="hint">填写衣服尺码表后可同时得到真实尺码结论；不填写则只生成占位示意。</p>
        <SizeChartEditor fields={APPAREL_CHART_FIELDS} rows={rows} onChange={setRows} />
      </details>

      <div className="actions">
        <button type="button" className="button" onClick={() => void generate()} disabled={pending}>
          {pending ? "生成中…" : "评估并生成示意"}
        </button>
      </div>

      {status && <p className="error">{status}</p>}
      {notice && <p className="notice">{notice}</p>}

      <PreviewImage
        photoId={generatedId}
        alt="衣服合身占位示意"
        caption="示意图（占位）：本人照片 + 衣服尺码照片本地合成"
      />
      {advice && <FitAdviceView advice={advice} />}
    </section>
  );
}
