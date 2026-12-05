import { useEffect, useState } from "react";
import { callCapability, type FitAdvice, messageOf, type ProfileView } from "../../api";
import { FitAdviceView } from "../../components/FitAdviceView";
import {
  APPAREL_CHART_FIELDS,
  emptySizeRow,
  parseSizeChartRows,
  SizeChartEditor,
  type SizeChartRowInput,
} from "../../components/SizeChartEditor";

export function ApparelPage() {
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [rows, setRows] = useState<SizeChartRowInput[]>([emptySizeRow()]);
  const [advice, setAdvice] = useState<FitAdvice | null>(null);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const [hasBody, setHasBody] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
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

  const submit = async () => {
    const sizeRows = parseSizeChartRows(rows, APPAREL_CHART_FIELDS);
    if (sizeRows.length === 0) {
      setStatus("请至少填写一行完整尺码（尺码名称 + 至少一项尺寸）");
      return;
    }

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

    setPending(true);
    setStatus("");
    try {
      const result = await callCapability<FitAdvice>("fit.recommend", {
        category: "apparel",
        offer,
      });
      setAdvice(result);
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
        结合个人身体数据与衣服尺码，给出可解释的尺码建议；照片与 AI 合成示意将在后续接入。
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
        <p className="hint">填写衣服尺码表后直接给出尺码结论；尺码照片解析将在下一阶段接入。</p>
        <SizeChartEditor fields={APPAREL_CHART_FIELDS} rows={rows} onChange={setRows} />
      </details>

      <div className="actions">
        <button type="button" className="button" onClick={() => void submit()} disabled={pending}>
          {pending ? "评估中…" : "获取尺码结论"}
        </button>
      </div>

      {status && <p className="error">{status}</p>}
      {advice && <FitAdviceView advice={advice} />}
    </section>
  );
}
