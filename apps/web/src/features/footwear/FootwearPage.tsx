import { useEffect, useState } from "react";
import {
  callCapability,
  type FitAdvice,
  type FootDomain,
  messageOf,
  type ProfileView,
} from "../../api";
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
  const [foot, setFoot] = useState<FootDomain>();
  const [hasFoot, setHasFoot] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    callCapability<ProfileView>("profile.get", { domains: ["foot"] })
      .then((profile) => {
        if (!cancelled) {
          setFoot(profile.foot);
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
    <section className="section workbench-page">
      <div className="workbench-head">
        <div>
          <h2>鞋子评估</h2>
          <p className="hint">
            录入鞋款尺码表（如 42 / 265），结合足部档案与历史买鞋反馈匹配鞋码。
          </p>
        </div>
      </div>

      <div className="workbench-2col">
        <div className="workbench-left">
          <div className="panel-card">
            <div className="panel-card-head">
              <h3>鞋款信息与尺码表</h3>
              <span className="hint">尺码单位：cm</span>
            </div>

            <div className="compact-info-grid">
              <label className="compact-field span-2">
                <span>商品名称</span>
                <input
                  value={title}
                  placeholder="如：日常慢跑鞋 / 德训鞋"
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              <label className="compact-field span-2">
                <span>品牌</span>
                <input
                  value={brand}
                  placeholder="用于参考历史反馈"
                  onChange={(event) => setBrand(event.target.value)}
                />
              </label>
            </div>

            <div className="compact-details">
              <SizeChartEditor
                fields={FOOTWEAR_CHART_FIELDS}
                rows={rows}
                onChange={setRows}
                sizePlaceholder="如 42 / 265"
              />
            </div>
          </div>
        </div>

        <div className="workbench-right">
          <div className="panel-card">
            <div className="panel-card-head">
              <h3>足部档案概览</h3>
              <a className="text-link" href="#/profile">
                修改足部数据
              </a>
            </div>
            {foot ? (
              <p className="status-text">
                脚长 {foot.lengthMm} mm
                {foot.widthMm ? ` · 脚宽 ${foot.widthMm} mm` : ""}
                {foot.instepMm ? ` · 脚背 ${foot.instepMm} mm` : ""}
              </p>
            ) : hasFoot === false ? (
              <p className="empty">
                还没有足部数据，请前往{" "}
                <a className="text-link" href="#/profile">
                  个人中心
                </a>{" "}
                填写脚长、脚宽。
              </p>
            ) : (
              <p className="hint">正在读取足部数据…</p>
            )}
          </div>

          <div className="workbench-sticky-bar">
            <button
              type="button"
              className="button full-width"
              onClick={() => void submit()}
              disabled={pending}
            >
              {pending ? "评估中…" : "获取尺码结论"}
            </button>
            {status && <p className="error">{status}</p>}
          </div>

          {advice && <FitAdviceView advice={advice} />}
        </div>
      </div>
    </section>
  );
}
