import { type FormEvent, useEffect, useState } from "react";
import {
  callCapability,
  type FitFeedbackRecord,
  type HistoryView,
  messageOf,
  type PurchaseRecord,
  uploadAsset,
} from "../api";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: HistoryView };

const PURCHASE_CATEGORIES = [
  { value: "apparel", label: "衣服" },
  { value: "footwear", label: "鞋子" },
  { value: "accessory", label: "配饰" },
  { value: "other", label: "其他" },
] as const;

const CATEGORY_LABEL = new Map<string, string>(
  PURCHASE_CATEGORIES.map((category) => [category.value, category.label]),
);

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("zh-CN");
}

function purchaseMeta(purchase: PurchaseRecord): string {
  const parts = [
    CATEGORY_LABEL.get(purchase.category) ?? purchase.category,
    purchase.sizeLabel,
    formatDate(purchase.purchasedAt),
  ];
  if (purchase.price) {
    parts.push(`${purchase.price.amount} ${purchase.price.currency}`);
  }
  return parts.filter(Boolean).join(" · ");
}

function feedbackMeta(record: FitFeedbackRecord): string {
  return [record.brand, record.shop, formatDate(record.recordedAt)].filter(Boolean).join(" · ");
}

export function HistoryList() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [category, setCategory] = useState<string>("apparel");
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [sizeLabel, setSizeLabel] = useState("");
  const [sizeFile, setSizeFile] = useState<File>();
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [formStatus, setFormStatus] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    callCapability<HistoryView>("history.list", {})
      .then((data) => {
        if (!cancelled) {
          setState({ status: "ready", data });
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setState({ status: "error", message: messageOf(cause) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!sizeFile) {
      setPreviewUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(sizeFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [sizeFile]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setFormStatus("请填写物品名称");
      return;
    }

    setSaving(true);
    setFormStatus("保存中…");
    try {
      let sizeAssetId: string | undefined;
      if (sizeFile) {
        sizeAssetId = (await uploadAsset(sizeFile, sizeFile.name)).id;
      }
      await callCapability("history.record_purchase", {
        category,
        title: trimmed,
        brand: brand.trim() || undefined,
        sizeLabel: sizeLabel.trim() || undefined,
        sizeAssetId,
        source: "manual",
      });
      const data = await callCapability<HistoryView>("history.list", {});
      setState({ status: "ready", data });
      setTitle("");
      setBrand("");
      setSizeLabel("");
      setSizeFile(undefined);
      setFormStatus("已保存");
    } catch (cause) {
      setFormStatus(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {state.status === "loading" && <p className="status-text">正在读取…</p>}
      {state.status === "error" && <p className="error">{state.message}</p>}

      {state.status === "ready" && (
        <>
          <div className="domain">
            <div className="domain-head">
              <h3>购买记录</h3>
              <span className="record-count">{state.data.purchases.length} 条</span>
            </div>

            <form className="purchase-form" onSubmit={(event) => void submit(event)}>
              <label className="field">
                <span>品类</span>
                <select value={category} onChange={(event) => setCategory(event.target.value)}>
                  {PURCHASE_CATEGORIES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>物品名称</span>
                <input
                  value={title}
                  placeholder="如：羊毛大衣"
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              <label className="field">
                <span>品牌</span>
                <input
                  value={brand}
                  placeholder="如：示例品牌"
                  onChange={(event) => setBrand(event.target.value)}
                />
              </label>
              <label className="field">
                <span>尺码</span>
                <input
                  value={sizeLabel}
                  placeholder="如：L / 41"
                  onChange={(event) => setSizeLabel(event.target.value)}
                />
              </label>
              <label className="purchase-photo">
                <span>尺码照片</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(event) => setSizeFile(event.target.files?.[0])}
                />
                {previewUrl && <img src={previewUrl} alt="尺码照片预览" />}
              </label>
              <div className="actions">
                <button type="submit" className="button" disabled={saving}>
                  {saving ? "保存中…" : "保存购买记录"}
                </button>
                {formStatus && <span className="status-text">{formStatus}</span>}
              </div>
            </form>

            {state.data.purchases.length === 0 ? (
              <p className="empty">还没有购买记录。</p>
            ) : (
              <ul className="record-list">
                {state.data.purchases.map((purchase) => (
                  <li key={purchase.id}>
                    <span className="primary">
                      {purchase.title ?? purchase.offerId}
                      {purchase.brand ? ` · ${purchase.brand}` : ""}
                    </span>
                    <span className="meta">
                      {purchaseMeta(purchase)}
                      {purchase.sizeAssetId && (
                        <a
                          className="asset-link"
                          href={`/api/assets/${purchase.sizeAssetId}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          尺码照片
                        </a>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="domain">
            <div className="domain-head">
              <h3>穿着反馈</h3>
              <span className="record-count">{state.data.feedback.length} 条</span>
            </div>
            {state.data.feedback.length === 0 ? (
              <p className="empty">还没有反馈。</p>
            ) : (
              <ul className="record-list">
                {state.data.feedback.map((record) => (
                  <li key={record.id}>
                    <span className="primary">
                      {record.feedback}
                      {record.comment ? ` · ${record.comment}` : ""}
                    </span>
                    <span className="meta">{feedbackMeta(record)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </>
  );
}
