import { useState } from "react";
import { callCapability, type FitAdvice, messageOf } from "../../api";

interface ChartField {
  key: string;
  label: string;
  unit: string;
}

const CATEGORIES = [
  { id: "apparel", label: "服饰" },
  { id: "footwear", label: "鞋" },
];

const CHART_FIELDS: Record<string, ChartField[]> = {
  apparel: [
    { key: "chestCm", label: "胸围", unit: "cm" },
    { key: "waistCm", label: "腰围", unit: "cm" },
    { key: "hipCm", label: "臀围", unit: "cm" },
    { key: "shoulderWidthCm", label: "肩宽", unit: "cm" },
  ],
  footwear: [
    { key: "lengthCm", label: "脚长", unit: "cm" },
    { key: "widthCm", label: "脚宽", unit: "cm" },
    { key: "instepCm", label: "脚背", unit: "cm" },
  ],
};

interface SizeRow {
  id: string;
  label: string;
  values: Record<string, string>;
}

function emptyRow(): SizeRow {
  return { id: crypto.randomUUID(), label: "", values: {} };
}

export function FitSection() {
  const [category, setCategory] = useState("apparel");
  const [title, setTitle] = useState("");
  const [brand, setBrand] = useState("");
  const [rows, setRows] = useState<SizeRow[]>([emptyRow()]);
  const [advice, setAdvice] = useState<FitAdvice | null>(null);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  const fields = CHART_FIELDS[category] ?? [];
  const rowStyle = {
    gridTemplateColumns: `80px repeat(${fields.length}, minmax(0, 1fr)) 56px`,
  };

  const updateRow = (index: number, next: SizeRow) => {
    setRows((previous) => previous.map((row, rowIndex) => (rowIndex === index ? next : row)));
  };

  const submit = async () => {
    if (!title.trim()) {
      setStatus("请填写商品名称");
      return;
    }
    const sizeRows = rows.flatMap((row) => {
      const label = row.label.trim();
      if (!label) {
        return [];
      }
      const measurements: Record<string, number> = {};
      for (const field of fields) {
        const raw = row.values[field.key]?.trim() ?? "";
        if (!raw) {
          continue;
        }
        const value = Number(raw);
        if (Number.isFinite(value) && value > 0) {
          measurements[field.key] = value;
        }
      }
      return Object.keys(measurements).length > 0 ? [{ label, measurements }] : [];
    });
    if (sizeRows.length === 0) {
      setStatus("请至少填写一行完整尺码");
      return;
    }

    const offer = {
      kind: "product",
      id: `local-${Date.now()}`,
      category,
      title: title.trim(),
      brand: brand.trim() || undefined,
      sizeChart: { unit: "cm", rows: sizeRows },
      images: [],
      attributes: {},
    };

    setPending(true);
    setStatus("");
    try {
      const result = await callCapability<FitAdvice>("fit.recommend", { category, offer });
      setAdvice(result);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="section">
      <h2>尺码建议</h2>

      <div className="controls">
        <label className="inline-field">
          <span>品类</span>
          <select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              setRows([emptyRow()]);
              setAdvice(null);
              setStatus("");
            }}
          >
            {CATEGORIES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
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

      <div className="chart">
        <div className="chart-title">
          <h3>尺码表</h3>
          <span className="hint">单位 cm；留空的列不参与计算</span>
        </div>
        <div className="size-table">
          <div className="size-row size-head" style={rowStyle}>
            <span>尺码</span>
            {fields.map((field) => (
              <span key={field.key}>{field.label}</span>
            ))}
            <span />
          </div>
          {rows.map((row, index) => (
            <div className="size-row" key={row.id} style={rowStyle}>
              <input
                value={row.label}
                placeholder="如 M"
                onChange={(event) => updateRow(index, { ...row, label: event.target.value })}
              />
              {fields.map((field) => (
                <input
                  key={field.key}
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  placeholder="—"
                  value={row.values[field.key] ?? ""}
                  onChange={(event) =>
                    updateRow(index, {
                      ...row,
                      values: { ...row.values, [field.key]: event.target.value },
                    })
                  }
                />
              ))}
              <button
                type="button"
                className="link-button"
                disabled={rows.length === 1}
                onClick={() => setRows((previous) => previous.filter((_, i) => i !== index))}
              >
                删除
              </button>
            </div>
          ))}
        </div>
        <div className="actions">
          <button
            type="button"
            className="button secondary"
            onClick={() => setRows((previous) => [...previous, emptyRow()])}
          >
            添加尺码
          </button>
          <button type="button" className="button" onClick={() => void submit()} disabled={pending}>
            {pending ? "计算中…" : "生成建议"}
          </button>
        </div>
      </div>

      {status && <p className="error">{status}</p>}

      {advice && (
        <div className="advice">
          <div className="advice-head">
            <span className="advice-size">{advice.result.pick?.label ?? "—"}</span>
            <span className="hint">
              适配分 {(advice.result.score * 100).toFixed(0)} · 置信度{" "}
              {(advice.result.confidence * 100).toFixed(0)}%
            </span>
          </div>
          <ul className="reasons">
            {advice.result.reasons.map((reason) => (
              <li key={`${reason.code}:${reason.message}`}>
                <span>{reason.message}</span>
                <code>{reason.code}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
