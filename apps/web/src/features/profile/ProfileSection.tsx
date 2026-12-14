import { useCallback, useEffect, useState } from "react";
import {
  CROWN_HEIGHTS,
  type CrownHeight,
  callCapability,
  FACE_SHAPES,
  type FaceShape,
  HAIR_DENSITIES,
  HAIR_LINES,
  HAIR_TEXTURES,
  type HairDensity,
  type HairlineType,
  type HairTexture,
  type HeadFaceDomain,
  messageOf,
  type ProfileView,
} from "../../api";
import { HistoryList } from "../../components/HistoryList";
import { PhotoUpload } from "../../components/PhotoUpload";
import {
  type MirrorBodyMetrics,
  ProportionMirrorCanvas,
} from "../../components/ProportionMirrorCanvas";
import {
  DEFAULT_FULL_BODY_KEY,
  DEFAULT_PORTRAIT_KEY,
  getPhotoCalibration,
  getSetting,
  setSetting,
} from "../../lib/photoStore";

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
  const [faceShape, setFaceShape] = useState<FaceShape | "">("");
  const [hairDensity, setHairDensity] = useState<HairDensity | "">("");
  const [hairTexture, setHairTexture] = useState<HairTexture | "">("");
  const [hairline, setHairline] = useState<HairlineType | "">("");
  const [crownHeight, setCrownHeight] = useState<CrownHeight | "">("");
  const [headCircumference, setHeadCircumference] = useState("");
  const [bodyStatus, setBodyStatus] = useState("");
  const [footStatus, setFootStatus] = useState("");
  const [headStatus, setHeadStatus] = useState("");
  const [portraitId, setPortraitId] = useState<string>();
  const [fullBodyId, setFullBodyId] = useState<string>();
  const [portraitCalibrated, setPortraitCalibrated] = useState(false);
  const [fullBodyCalibrated, setFullBodyCalibrated] = useState(false);
  const [calibratingRole, setCalibratingRole] = useState<"fullBody" | "portrait" | null>(null);
  const [calibrationLockProportion, setCalibrationLockProportion] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const applyHeadFace = useCallback((headFace: HeadFaceDomain | undefined) => {
    setFaceShape(headFace?.faceShape ?? "");
    setHairDensity(headFace?.hairDensity ?? "");
    setHairTexture(headFace?.hairTexture ?? "");
    setHairline(headFace?.hairline ?? "");
    setCrownHeight(headFace?.crownHeight ?? "");
    setHeadCircumference(
      headFace?.headCircumferenceCm !== undefined ? String(headFace.headCircumferenceCm) : "",
    );
  }, []);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const profile = await callCapability<ProfileView>("profile.get", {});
      setBody(toInputs(profile.body, BODY_FIELDS));
      setFoot(toInputs(profile.foot, FOOT_FIELDS));
      applyHeadFace(profile.head_face);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [applyHeadFace]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      getSetting(DEFAULT_PORTRAIT_KEY).catch(() => undefined),
      getSetting(DEFAULT_FULL_BODY_KEY).catch(() => undefined),
    ]).then(([portrait, fullBody]) => {
      if (cancelled) {
        return;
      }
      setPortraitId(portrait);
      setFullBodyId(fullBody);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveDomain = async (
    domain: "body" | "foot",
    fields: Field[],
    inputs: Inputs,
    setStatus: (status: string) => void,
    apply: (profile: ProfileView) => void,
  ) => {
    const { data, error: invalid } = readValues(fields, inputs);
    if (!data) {
      setStatus(invalid ?? "请检查输入");
      return;
    }
    setStatus("保存中…");
    try {
      const profile = await callCapability<ProfileView>("profile.update", { domain, data });
      apply(profile);
      setStatus("已保存");
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  const saveHead = async () => {
    const data: Record<string, unknown> = {};
    if (faceShape) {
      data.faceShape = faceShape;
    }
    if (hairDensity) {
      data.hairDensity = hairDensity;
    }
    if (hairTexture) {
      data.hairTexture = hairTexture;
    }
    if (hairline) {
      data.hairline = hairline;
    }
    if (crownHeight) {
      data.crownHeight = crownHeight;
    }
    const raw = headCircumference.trim();
    if (raw) {
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        setHeadStatus("头围需要是正数");
        return;
      }
      data.headCircumferenceCm = value;
    }

    setHeadStatus("保存中…");
    try {
      const profile = await callCapability<ProfileView>("profile.update", {
        domain: "head_face",
        data,
      });
      applyHeadFace(profile.head_face);
      setHeadStatus("已保存");
    } catch (cause) {
      setHeadStatus(messageOf(cause));
    }
  };

  const refreshCalibrationStatus = useCallback(async () => {
    const [portraitCal, fullBodyCal] = await Promise.all([
      getPhotoCalibration(portraitId).catch(() => undefined),
      getPhotoCalibration(fullBodyId).catch(() => undefined),
    ]);
    setPortraitCalibrated(Boolean(portraitCal));
    setFullBodyCalibrated(Boolean(fullBodyCal));
  }, [portraitId, fullBodyId]);

  useEffect(() => {
    void refreshCalibrationStatus();
  }, [refreshCalibrationStatus]);

  const toNumber = (raw: string | undefined): number | undefined => {
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : undefined;
  };
  const bodyMetrics: MirrorBodyMetrics = {
    heightCm: toNumber(body.heightCm),
    shoulderWidthCm: toNumber(body.shoulderWidthCm),
    chestCm: toNumber(body.chestCm),
    waistCm: toNumber(body.waistCm),
  };

  const changePortrait = (photoId: string | undefined) => {
    setPortraitId(photoId);
    void setSetting(DEFAULT_PORTRAIT_KEY, photoId).catch(() => undefined);
  };

  const changeFullBody = (photoId: string | undefined) => {
    setFullBodyId(photoId);
    void setSetting(DEFAULT_FULL_BODY_KEY, photoId).catch(() => undefined);
  };

  return (
    <section className="section">
      <h2>个人中心</h2>

      {loading && <p className="status-text">正在读取…</p>}
      {!loading && error && (
        <div className="error-card">
          <div>
            <strong>读取个人档案失败</strong>
            <p className="error">{error}</p>
          </div>
          <button type="button" className="button secondary" onClick={() => void loadProfile()}>
            重试
          </button>
        </div>
      )}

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
                onClick={() =>
                  void saveDomain("body", BODY_FIELDS, body, setBodyStatus, (profile) =>
                    setBody(toInputs(profile.body, BODY_FIELDS)),
                  )
                }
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
                onClick={() =>
                  void saveDomain("foot", FOOT_FIELDS, foot, setFootStatus, (profile) =>
                    setFoot(toInputs(profile.foot, FOOT_FIELDS)),
                  )
                }
              >
                保存足部数据
              </button>
            </div>
          </div>

          <div className="domain">
            <div className="domain-head">
              <h3>头部与脸型</h3>
              <span className="status-text">{headStatus}</span>
            </div>
            <div className="fields">
              <label className="field">
                <span>脸型</span>
                <select
                  value={faceShape}
                  onChange={(event) => setFaceShape(event.target.value as FaceShape | "")}
                >
                  <option value="">未选择</option>
                  {FACE_SHAPES.map((shape) => (
                    <option key={shape.value} value={shape.value}>
                      {shape.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>发量</span>
                <select
                  value={hairDensity}
                  onChange={(event) => setHairDensity(event.target.value as HairDensity | "")}
                >
                  <option value="">未选择</option>
                  {HAIR_DENSITIES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>发质</span>
                <select
                  value={hairTexture}
                  onChange={(event) => setHairTexture(event.target.value as HairTexture | "")}
                >
                  <option value="">未选择</option>
                  {HAIR_TEXTURES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>发际线</span>
                <select
                  value={hairline}
                  onChange={(event) => setHairline(event.target.value as HairlineType | "")}
                >
                  <option value="">未选择</option>
                  {HAIR_LINES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>颅顶高度</span>
                <select
                  value={crownHeight}
                  onChange={(event) => setCrownHeight(event.target.value as CrownHeight | "")}
                >
                  <option value="">未选择</option>
                  {CROWN_HEIGHTS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>
                  头围
                  <em>cm</em>
                </span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  placeholder="—"
                  value={headCircumference}
                  onChange={(event) => setHeadCircumference(event.target.value)}
                />
              </label>
            </div>
            <div className="actions">
              <button type="button" className="button" onClick={() => void saveHead()}>
                保存头部数据
              </button>
            </div>
          </div>

          <div className="domain">
            <div className="domain-head">
              <h3>常用照片（算法基准图）</h3>
              <span className="status-text">各试穿页默认带入 · 支持一次性标定保存</span>
            </div>
            <div className="photo-grid">
              <div>
                <PhotoUpload label="本人照片" photoId={portraitId} onChange={changePortrait} />
                {portraitId && (
                  <div className="profile-cal-bar">
                    <span className={portraitCalibrated ? "badge configured" : "badge"}>
                      {portraitCalibrated ? "已完成比例标定" : "未标定"}
                    </span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        setCalibratingRole((prev) => (prev === "portrait" ? null : "portrait"))
                      }
                    >
                      {calibratingRole === "portrait" ? "收起标定" : "标定本人照"}
                    </button>
                  </div>
                )}
              </div>
              <div>
                <PhotoUpload label="全身照片" photoId={fullBodyId} onChange={changeFullBody} />
                {fullBodyId && (
                  <div className="profile-cal-bar">
                    <span className={fullBodyCalibrated ? "badge configured" : "badge"}>
                      {fullBodyCalibrated ? "已完成比例标定" : "未标定"}
                    </span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        setCalibratingRole((prev) => (prev === "fullBody" ? null : "fullBody"));
                        void refreshCalibrationStatus();
                      }}
                    >
                      {calibratingRole === "fullBody" ? "收起标定" : "标定全身照"}
                    </button>
                  </div>
                )}
              </div>
            </div>
            {calibratingRole && (calibratingRole === "fullBody" ? fullBodyId : portraitId) && (
              <div className="profile-cal-drawer">
                <div className="profile-cal-head">
                  <strong>
                    {calibratingRole === "fullBody" ? "全身照" : "本人照"} · 一次性身体比例标定
                  </strong>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setCalibratingRole(null);
                      void refreshCalibrationStatus();
                    }}
                  >
                    完成收起
                  </button>
                </div>
                <ProportionMirrorCanvas
                  key={`${calibratingRole}:${calibratingRole === "fullBody" ? fullBodyId : portraitId}`}
                  photoId={calibratingRole === "fullBody" ? fullBodyId : portraitId}
                  onPhotoChange={calibratingRole === "fullBody" ? changeFullBody : changePortrait}
                  showProfileSelector={false}
                  defaultCalibrationOpen
                  photoLabel={calibratingRole === "fullBody" ? "全身照片" : "本人照片"}
                  bodyMetrics={bodyMetrics}
                  garmentMetrics={{
                    garmentLengthCm: 65,
                    garmentShoulderCm: 44,
                    garmentChestCm: 104,
                  }}
                  lockProportion={calibrationLockProportion}
                  onLockProportionChange={setCalibrationLockProportion}
                />
              </div>
            )}
          </div>

          <HistoryList />
        </>
      )}
    </section>
  );
}
