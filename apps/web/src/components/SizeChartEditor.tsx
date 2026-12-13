import type { SizeChartRow } from "@freestyle/core/contracts";

export type { SizeChartRow };

export interface ChartField {
  key: string;
  label: string;
  unit: string;
}

export interface SizeChartRowInput {
  id: string;
  label: string;
  values: Record<string, string>;
}

export const APPAREL_CHART_FIELDS: ChartField[] = [
  { key: "chestCm", label: "胸围", unit: "cm" },
  { key: "waistCm", label: "腰围", unit: "cm" },
  { key: "hipCm", label: "臀围", unit: "cm" },
  { key: "shoulderWidthCm", label: "肩宽", unit: "cm" },
  { key: "lengthCm", label: "衣长", unit: "cm" },
  { key: "sleeveLengthCm", label: "袖长", unit: "cm" },
];

export const FOOTWEAR_CHART_FIELDS: ChartField[] = [
  { key: "lengthCm", label: "脚长", unit: "cm" },
  { key: "widthCm", label: "脚宽", unit: "cm" },
  { key: "instepCm", label: "脚背", unit: "cm" },
];

export function emptySizeRow(): SizeChartRowInput {
  return { id: crypto.randomUUID(), label: "", values: {} };
}

export function parseSizeChartRows(
  rows: SizeChartRowInput[],
  fields: ChartField[],
): SizeChartRow[] {
  return rows.flatMap((row) => {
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
}

export function SizeChartEditor(props: {
  fields: ChartField[];
  rows: SizeChartRowInput[];
  onChange: (rows: SizeChartRowInput[]) => void;
  sizePlaceholder?: string;
}) {
  const { fields, rows, onChange, sizePlaceholder } = props;
  const rowStyle = {
    gridTemplateColumns: `80px repeat(${fields.length}, minmax(0, 1fr)) 56px`,
  };

  const updateRow = (index: number, next: SizeChartRowInput) => {
    onChange(rows.map((row, rowIndex) => (rowIndex === index ? next : row)));
  };

  return (
    <>
      <div className="size-table">
        <div className="size-row size-head" style={rowStyle}>
          <span>尺码</span>
          {fields.map((field) => (
            <span key={field.key}>
              {field.label} ({field.unit})
            </span>
          ))}
          <span />
        </div>
        {rows.map((row, index) => (
          <div className="size-row" key={row.id} style={rowStyle}>
            <input
              value={row.label}
              placeholder={sizePlaceholder ?? "如 M"}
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
              onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}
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
          onClick={() => onChange([...rows, emptySizeRow()])}
        >
          添加尺码
        </button>
      </div>
    </>
  );
}
