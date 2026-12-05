import { useEffect, useState } from "react";
import { callCapability, type FitAdvice, messageOf, type ProfileView } from "../../api";
import { FitAdviceView } from "../../components/FitAdviceView";
import {
  emptySizeRow,
  FOOTWEAR_CHART_FIELDS,
  parseSizeChartRows,
  SizeChartEditor,
  type SizeChartRowInput,
} from "../../components/SizeChartEditor";

export function FootwearPage() {
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [rows, setRows] = useState<SizeChartRowInput[]>([emptySizeRow()]);
  const [advice, setAdvice] = useState<FitAdvice | null>(null);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const [hasFoot, setHasFoot] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    callCapability<ProfileView>("profile.get", { domains: ["foot"] })
      .then((profile) => {
        if (!cancelled) {
          setHasFoot(Boolean(profile.foot));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasFoot(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async () => {
    const sizeRows = parseSizeChartRows(rows, FOOTWEAR_CHART_FIELDS);
    if (sizeRows.length === 0) {
      setStatus("请至少填写一行完整尺码（尺码名称 + 至少一项尺寸）");
      return;
    }

    const offer = {
      kind: "product",
      id: `local-${Date.now()}`,
      category: "footwear",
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
        category: "footwear",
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
      <h2>鞋子评估</h2>
      <p className="hint">根据脚长、脚宽与商品尺码表给出尺码建议，不生成合成图片。</p>

      {hasFoot === false && (
        <p className="hint">
          还没有足部数据，先前往{" "}
          <a className="text-link" href="#/profile">
            个人中心
          </a>{" "}
          填写脚长、脚宽。
        </p>
      )}

      <div className="controls">
        <label className="inline-field wide">
          <span>商品名称</span>
          <input
            value={title}
            placeholder="如：日常跑鞋"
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

      <div className="details">
        <p className="hint">尺码表按 cm 填写脚长；填写的列越多，建议越稳定。</p>
        <SizeChartEditor fields={FOOTWEAR_CHART_FIELDS} rows={rows} onChange={setRows} />
      </div>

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
