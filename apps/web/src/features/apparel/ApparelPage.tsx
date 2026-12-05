import { useEffect, useState } from "react";
import {
  callCapability,
  type FitAdvice,
  generatePreview,
  getPreviewStatus,
  type HistoryView,
  messageOf,
  type PreviewStatus,
  type ProfileView,
  type PurchaseRecord,
} from "../../api";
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
import { saveGeneratedImage, uploadPhotoAsset } from "../../lib/preview";

export function ApparelPage() {
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [rows, setRows] = useState<SizeChartRowInput[]>([emptySizeRow()]);
  const [portraitId, setPortraitId] = useState<string>();
  const [sizePhotoId, setSizePhotoId] = useState<string>();
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [purchaseId, setPurchaseId] = useState("");
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>();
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
    callCapability<HistoryView>("history.list", { category: "apparel" })
      .then((history) => {
        if (!cancelled) {
          setPurchases(history.purchases);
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

  const selectedPurchase = purchases.find((purchase) => purchase.id === purchaseId);

  const selectPurchase = (id: string) => {
    setPurchaseId(id);
    const purchase = purchases.find((record) => record.id === id);
    if (purchase) {
      setTitle(purchase.title ?? "");
      setBrand(purchase.brand ?? "");
    }
  };

  const composePlaceholder = async () => {
    const blob = await composePairPreview({
      title: "衣服合身示意",
      note: "示意图（占位）：真实试穿合成待后端接入",
      backgroundPhotoId: portraitId,
      insetPhotoId: sizePhotoId,
      insetLabel: "衣服尺码",
    });
    setGeneratedId(await savePhoto(blob, "generated"));
  };

  const generate = async () => {
    if (!portraitId) {
      setStatus("请先选择本人照片");
      return;
    }
    if (!sizePhotoId && !selectedPurchase?.sizeAssetId) {
      setStatus("请先选择衣服尺码照片或购买记录");
      return;
    }

    const sizeRows = parseSizeChartRows(rows, APPAREL_CHART_FIELDS);
    setPending(true);
    setStatus("");
    setNotice("");
    try {
      let generated = false;

      if (previewStatus?.configured) {
        const subjectAssetId = await uploadPhotoAsset(portraitId);
        if (!subjectAssetId) {
          throw new Error("本人照片读取失败");
        }
        const localSizeAssetId = await uploadPhotoAsset(sizePhotoId);
        const result = await generatePreview({
          scene: "apparel",
          subjectAssetId,
          purchaseId: selectedPurchase?.id,
          referenceAssetIds: localSizeAssetId ? [localSizeAssetId] : [],
          title: title.trim() || undefined,
          brand: brand.trim() || undefined,
          sizeLabel: selectedPurchase?.sizeLabel,
          sizeChart: sizeRows,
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

      {hasBody === false && (
        <p className="empty">
          还没有身体数据，先前往{" "}
          <a className="text-link" href="#/profile">
            个人中心
          </a>{" "}
          填写身高、体重与围度。
        </p>
      )}

      <div className="photo-grid">
        <PhotoUpload label="本人照片" photoId={portraitId} onChange={setPortraitId} />
        <PhotoUpload label="衣服尺码照片" photoId={sizePhotoId} onChange={setSizePhotoId} />
      </div>

      <div className="controls">
        <label className="inline-field wide">
          <span>购买记录</span>
          <select value={purchaseId} onChange={(event) => selectPurchase(event.target.value)}>
            <option value="">手动填写</option>
            {purchases.map((purchase) => (
              <option key={purchase.id} value={purchase.id}>
                {purchase.title ?? purchase.offerId}
                {purchase.brand ? ` · ${purchase.brand}` : ""}
                {purchase.sizeLabel ? ` · ${purchase.sizeLabel}` : ""}
              </option>
            ))}
          </select>
        </label>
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
        <SizeChartEditor fields={APPAREL_CHART_FIELDS} rows={rows} onChange={setRows} />
      </details>

      <div className="actions">
        <button type="button" className="button" onClick={() => void generate()} disabled={pending}>
          {pending ? "生成中…" : "评估并生成"}
        </button>
      </div>

      {status && <p className="error">{status}</p>}
      {notice && <p className="notice">{notice}</p>}

      <PreviewImage photoId={generatedId} alt="衣服合身示意" />
      {advice && <FitAdviceView advice={advice} />}
    </section>
  );
}
