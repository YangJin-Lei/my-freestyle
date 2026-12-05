import { useEffect, useState } from "react";
import { callCapability, messageOf, type ProfileView } from "../../api";

interface Field {
  key: string;
  label: string;
  unit: string;
  required?: boolean;
}

const BODY_FIELDS: Field[] = [
  { key: "heightCm", label: "身高", unit: "cm", required: true },
  { key: "weightKg", label: "体重", unit: "kg", required: true },
  { key: "chestCm", label: "胸围", unit: "cm" },
  { key: "waistCm", label: "腰围", unit: "cm" },
  { key: "hipCm", label: "臀围", unit: "cm" },
  { key: "shoulderWidthCm", label: "肩宽", unit: "cm" },
];

const FOOT_FIELDS: Field[] = [
  { key: "lengthMm", label: "脚长", unit: "mm", required: true },
  { key: "widthMm", label: "脚宽", unit: "mm" },
  { key: "instepMm", label: "脚背", unit: "mm" },
];

type Inputs = Record<string, string>;

function toInputs(source: object | undefined, fields: Field[]): Inputs {
  const record = source as Record<string, unknown> | undefined;
  const inputs: Inputs = {};
  for (const field of fields) {
    const value = record?.[field.key];
    if (typeof value === "number") {
      inputs[field.key] = String(value);
    }
  }
  return inputs;
}

function readValues(
  fields: Field[],
  inputs: Inputs,
): { data?: Record<string, number>; error?: string } {
  const data: Record<string, number> = {};
  for (const field of fields) {
    const raw = inputs[field.key]?.trim() ?? "";
    if (!raw) {
      if (field.required) {
        return { error: `请填写${field.label}` };
      }
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
      return { error: `${field.label}需要是正数` };
    }
    data[field.key] = value;
  }
  return { data };
}

function DomainFields(props: {
  fields: Field[];
  values: Inputs;
  onChange: (key: string, value: string) => void;
}) {
  return (
    <div className="fields">
      {props.fields.map((field) => (
        <label className="field" key={field.key}>
          <span>
            {field.label}
            <em>{field.unit}</em>
          </span>
          <input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            placeholder="—"
            value={props.values[field.key] ?? ""}
            onChange={(event) => props.onChange(field.key, event.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

export function ProfileSection() {
  const [body, setBody] = useState<Inputs>({});
  const [foot, setFoot] = useState<Inputs>({});
  const [bodyStatus, setBodyStatus] = useState("");
  const [footStatus, setFootStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    callCapability<ProfileView>("profile.get", {})
      .then((profile) => {
        if (cancelled) {
          return;
        }
        setBody(toInputs(profile.body, BODY_FIELDS));
        setFoot(toInputs(profile.foot, FOOT_FIELDS));
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async (
    domain: "body" | "foot",
    fields: Field[],
    inputs: Inputs,
    setStatus: (status: string) => void,
  ) => {
    const { data, error: invalid } = readValues(fields, inputs);
    if (!data) {
      setStatus(invalid ?? "请检查输入");
      return;
    }
    setStatus("保存中…");
    try {
      const profile = await callCapability<ProfileView>("profile.update", { domain, data });
      if (domain === "body") {
        setBody(toInputs(profile.body, BODY_FIELDS));
      } else {
        setFoot(toInputs(profile.foot, FOOT_FIELDS));
      }
      setStatus("已保存");
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  return (
    <section className="section">
      <h2>个人数据</h2>
      {loading && <p className="hint">正在读取…</p>}
      {error && <p className="error">{error}</p>}
      {!loading && !error && (
        <>
          <div className="domain">
            <div className="domain-head">
              <h3>身体</h3>
              <span className="status-text">{bodyStatus}</span>
            </div>
            <DomainFields
              fields={BODY_FIELDS}
              values={body}
              onChange={(key, value) => setBody((previous) => ({ ...previous, [key]: value }))}
            />
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={() => void save("body", BODY_FIELDS, body, setBodyStatus)}
              >
                保存身体数据
              </button>
            </div>
          </div>

          <div className="domain">
            <div className="domain-head">
              <h3>足部</h3>
              <span className="status-text">{footStatus}</span>
            </div>
            <DomainFields
              fields={FOOT_FIELDS}
              values={foot}
              onChange={(key, value) => setFoot((previous) => ({ ...previous, [key]: value }))}
            />
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={() => void save("foot", FOOT_FIELDS, foot, setFootStatus)}
              >
                保存足部数据
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
