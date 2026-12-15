import { useCallback, useEffect, useState } from "react";
import {
  listProviders,
  messageOf,
  type ProviderFlavor,
  type ProviderKind,
  type ProviderTestResult,
  type ProviderView,
  removeProvider,
  saveProvider,
  setDefaultProvider,
  testProvider,
} from "../../api";
import {
  GEMINI_ASPECT_RATIOS,
  GEMINI_IMAGE_MODELS,
  type ModelOption,
  OPENAI_IMAGE_COMPLEXITIES,
  OPENAI_IMAGE_MODELS,
  OPENAI_IMAGE_QUALITIES,
  OPENAI_IMAGE_SIZES,
  OPENROUTER_IMAGE_MODELS,
  OPENROUTER_IMAGE_RESOLUTIONS,
  type ProviderPreset,
  presetsOf,
} from "./presets";

function recommendedModelsForFlavor(flavor: ProviderFlavor): readonly ModelOption[] | undefined {
  if (flavor === "gemini") {
    return GEMINI_IMAGE_MODELS;
  }
  if (flavor === "openrouter") {
    return OPENROUTER_IMAGE_MODELS;
  }
  if (flavor === "openai") {
    return OPENAI_IMAGE_MODELS;
  }
  return undefined;
}

const KIND_META: Record<
  ProviderKind,
  { title: string; description: string; defaultLabel: string; makeDefaultLabel: string }
> = {
  image: {
    title: "生图模型",
    description: "用于衣服、发型与综合搭配的试穿效果生成。",
    defaultLabel: "自定义生图服务",
    makeDefaultLabel: "保存后设为默认生图服务",
  },
  text: {
    title: "文本模型",
    description: "用于后续的搭配分析、尺码建议等文本能力。",
    defaultLabel: "自定义文本服务",
    makeDefaultLabel: "保存后设为默认文本服务",
  },
  video: {
    title: "视频模型",
    description: "预留入口，后续用于生成动态试穿画面。",
    defaultLabel: "自定义视频服务",
    makeDefaultLabel: "保存后设为默认视频服务",
  },
};

interface Draft {
  id?: string;
  presetId: string;
  label: string;
  baseURL: string;
  model: string;
  flavor: ProviderFlavor;
  accountId: string;
  apiKey: string;
  apiKeyEnv: string;
  mode: "generations" | "edits";
  size: string;
  quality: string;
  complexity: string;
  resolution: string;
  aspectRatio: string;
  extra: Record<string, unknown>;
  sharedText: boolean;
  makeDefault: boolean;
  keySource: "settings" | "env" | "none";
  keyMasked?: string;
}

function draftFromPreset(preset: ProviderPreset): Draft {
  return {
    presetId: preset.id,
    label: preset.label,
    baseURL: preset.baseURL,
    model: preset.model,
    flavor: preset.flavor ?? "openai",
    accountId: "",
    apiKey: "",
    apiKeyEnv: preset.apiKeyEnv ?? "",
    mode: preset.mode ?? "generations",
    size: preset.size ?? "",
    quality: preset.quality ?? "",
    complexity: "",
    resolution: "",
    aspectRatio: preset.aspectRatio ?? "",
    extra: {},
    sharedText: false,
    makeDefault: false,
    keySource: "none",
  };
}

function emptyDraft(kind: ProviderKind): Draft {
  return {
    presetId: "custom",
    label: KIND_META[kind].defaultLabel,
    baseURL: "",
    model: "",
    flavor: "openai",
    accountId: "",
    apiKey: "",
    apiKeyEnv: "",
    mode: "generations",
    size: "",
    quality: "",
    complexity: "",
    resolution: "",
    aspectRatio: "",
    extra: {},
    sharedText: false,
    makeDefault: false,
    keySource: "none",
  };
}

function draftFromProvider(provider: ProviderView): Draft {
  const rawComplexity = provider.extra?.complexity;
  const rawResolution = provider.extra?.resolution;
  return {
    id: provider.id,
    presetId: provider.id,
    label: provider.label,
    baseURL: provider.baseURL,
    model: provider.model,
    flavor: provider.flavor,
    accountId: provider.accountId ?? "",
    apiKey: "",
    apiKeyEnv: provider.apiKeyEnv,
    mode: provider.mode,
    size: provider.size ?? "",
    quality: provider.quality ?? "",
    complexity: typeof rawComplexity === "string" && rawComplexity !== "auto" ? rawComplexity : "",
    resolution: typeof rawResolution === "string" ? rawResolution : "",
    aspectRatio: provider.aspectRatio ?? "",
    extra: provider.extra ? { ...provider.extra } : {},
    sharedText: provider.sharedText,
    makeDefault: provider.isDefault,
    keySource: provider.keySource,
    keyMasked: provider.keyMasked,
  };
}

function uniqueProviderId(
  kind: ProviderKind,
  presetId: string,
  providers: readonly ProviderView[],
): string {
  const base = presetId === "custom" ? `custom-${kind}` : presetId;
  const used = new Set(
    providers.filter((provider) => provider.source === "settings").map((provider) => provider.id),
  );
  if (!used.has(base)) {
    return base;
  }
  let index = 2;
  while (used.has(`${base}-${index}`)) {
    index += 1;
  }
  return `${base}-${index}`;
}

function keyLabel(provider: ProviderView): string {
  if (provider.keySource === "settings") {
    return `密钥已保存 ${provider.keyMasked ?? ""}`.trim();
  }
  if (provider.keySource === "env") {
    return `密钥来自环境变量 ${provider.apiKeyEnv}`;
  }
  return provider.apiKeyEnv ? `未填写密钥，也可以设置环境变量 ${provider.apiKeyEnv}` : "未填写密钥";
}

function ProviderSection({
  kind,
  providers,
  onChange,
}: {
  kind: ProviderKind;
  providers: readonly ProviderView[];
  onChange: (providers: ProviderView[]) => void;
}) {
  const meta = KIND_META[kind];
  const presets = presetsOf(kind);
  const own = providers.filter((provider) => provider.kind === kind);
  const sharedImage =
    kind === "text"
      ? providers.filter(
          (provider) => provider.kind === "image" && provider.sharedText && provider.configured,
        )
      : [];
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [tests, setTests] = useState<Record<string, ProviderTestResult>>({});

  const startNew = () => {
    const preset = presets[0];
    setDraft(preset ? draftFromPreset(preset) : emptyDraft(kind));
    setNotice("");
  };

  const edit = (provider: ProviderView) => {
    setDraft(draftFromProvider(provider));
    setNotice("");
  };

  const applyPreset = (presetId: string) => {
    if (presetId === "custom") {
      setDraft({ ...emptyDraft(kind), id: draft?.id });
      return;
    }
    const preset = presets.find((item) => item.id === presetId);
    if (preset) {
      setDraft({
        ...draftFromPreset(preset),
        id: draft?.id,
        makeDefault: draft?.makeDefault ?? false,
      });
    }
  };

  const submit = async () => {
    if (!draft) {
      return;
    }
    const isCloudflare = draft.flavor === "cloudflare";
    const endpointReady = isCloudflare
      ? Boolean(draft.accountId.trim())
      : Boolean(draft.baseURL.trim());
    if (!draft.label.trim() || !draft.model.trim() || !endpointReady) {
      setNotice(
        isCloudflare ? "请填写名称、Account ID 与模型名称" : "请填写名称、Base URL 与模型名称",
      );
      return;
    }
    const id = draft.id ?? uniqueProviderId(kind, draft.presetId, providers);
    setBusy(true);
    setNotice("保存中…");
    try {
      const nextExtra = { ...draft.extra };
      if (kind === "image" && (draft.flavor === "openai" || draft.flavor === "openrouter")) {
        const trimmedComplexity = draft.complexity.trim();
        const isOpenRouterOpenAI =
          draft.flavor === "openrouter" && draft.model.trim().toLowerCase().startsWith("openai/");
        if (trimmedComplexity && (draft.flavor === "openai" || isOpenRouterOpenAI)) {
          nextExtra.complexity = trimmedComplexity;
        } else {
          delete nextExtra.complexity;
        }
        const trimmedResolution = draft.resolution.trim();
        if (trimmedResolution && draft.flavor === "openrouter" && !isOpenRouterOpenAI) {
          nextExtra.resolution = trimmedResolution;
        } else {
          delete nextExtra.resolution;
        }
      }
      const next = await saveProvider(id, {
        kind,
        label: draft.label.trim(),
        baseURL: isCloudflare ? undefined : draft.baseURL.trim(),
        model: draft.model.trim(),
        flavor: draft.flavor,
        accountId: isCloudflare ? draft.accountId.trim() : undefined,
        apiKey: draft.apiKey.trim() || undefined,
        apiKeyEnv: draft.apiKeyEnv.trim() || undefined,
        mode: kind === "image" && draft.flavor === "openai" ? draft.mode : undefined,
        size:
          kind === "image" && draft.flavor !== "gemini" && draft.flavor !== "openrouter"
            ? draft.size.trim()
            : undefined,
        quality:
          kind === "image" && (draft.flavor === "openai" || draft.flavor === "openrouter")
            ? draft.quality.trim()
            : undefined,
        aspectRatio:
          kind === "image" && (draft.flavor === "gemini" || draft.flavor === "openrouter")
            ? draft.aspectRatio.trim()
            : undefined,
        extra:
          kind === "image" && (draft.flavor === "openai" || draft.flavor === "openrouter")
            ? nextExtra
            : undefined,
        sharedText: kind === "image" ? draft.sharedText : false,
        makeDefault: draft.makeDefault,
      });
      onChange(next);
      setDraft(undefined);
      setNotice("已保存，立即生效");
    } catch (cause) {
      setNotice(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async () => {
    if (!draft?.id || !window.confirm("清除已保存的 API 密钥？")) {
      return;
    }
    const isCloudflare = draft.flavor === "cloudflare";
    setBusy(true);
    setNotice("清除中…");
    try {
      const next = await saveProvider(draft.id, {
        kind,
        label: draft.label,
        baseURL: isCloudflare ? undefined : draft.baseURL,
        model: draft.model,
        flavor: draft.flavor,
        accountId: isCloudflare ? draft.accountId : undefined,
        clearApiKey: true,
      });
      onChange(next);
      const updated = next.find((provider) => provider.id === draft.id);
      setDraft(updated ? draftFromProvider(updated) : { ...draft, apiKey: "" });
      setNotice("已清除本地密钥");
    } catch (cause) {
      setNotice(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const test = async (provider: ProviderView) => {
    setBusy(true);
    setTests((previous) => ({
      ...previous,
      [provider.id]: { ok: false, message: "正在连接…" },
    }));
    try {
      const result = await testProvider(provider.id);
      setTests((previous) => ({ ...previous, [provider.id]: result }));
    } catch (cause) {
      setTests((previous) => ({
        ...previous,
        [provider.id]: { ok: false, message: messageOf(cause) },
      }));
    } finally {
      setBusy(false);
    }
  };

  const makeDefault = async (provider: ProviderView) => {
    setBusy(true);
    setNotice("设置中…");
    try {
      onChange(await setDefaultProvider(kind, provider.id));
      setNotice(`已将 ${provider.label} 设为默认`);
    } catch (cause) {
      setNotice(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (provider: ProviderView) => {
    if (!window.confirm(`删除 ${provider.label} 的本地配置与密钥？`)) {
      return;
    }
    setBusy(true);
    setNotice("删除中…");
    try {
      onChange(await removeProvider(provider.id));
      if (draft?.id === provider.id) {
        setDraft(undefined);
      }
      setNotice("已删除");
    } catch (cause) {
      setNotice(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const keyPlaceholder =
    draft?.keySource === "settings"
      ? `已保存 ${draft.keyMasked ?? ""}，留空表示不修改`
      : draft?.keySource === "env"
        ? `已从环境变量 ${draft.apiKeyEnv} 读取，留空保持不变`
        : draft?.flavor === "cloudflare"
          ? "粘贴 Cloudflare API Token，只保存在本机"
          : "粘贴 API Key，只保存在本机";

  return (
    <div className="settings-section">
      <div className="settings-head">
        <div>
          <h3>{meta.title}</h3>
          <p className="hint">{meta.description}</p>
        </div>
        <button type="button" className="link-button" onClick={startNew}>
          添加
        </button>
      </div>

      {own.length === 0 && (
        <p className="empty">
          还没有添加{meta.title}。{kind === "video" ? "可以先填写密钥，功能开放后直接可用。" : ""}
        </p>
      )}

      {kind === "text" && own.length === 0 && sharedImage.length > 0 && (
        <p className="notice">当前会复用生图服务「{sharedImage[0]?.label}」作为文本 API。</p>
      )}

      {own.map((provider) => {
        const result = tests[provider.id];
        return (
          <div className="provider-row" key={provider.id}>
            <div className="provider-main">
              <div className="provider-title">
                <span>{provider.label}</span>
                <span className={provider.configured ? "badge configured" : "badge"}>
                  {provider.configured ? "已配置" : "未配置"}
                </span>
                {provider.isDefault && <span className="badge active">使用中</span>}
                {provider.source === "config" && <span className="badge">配置文件</span>}
              </div>
              <div className="provider-meta">
                {provider.flavor === "cloudflare"
                  ? `Cloudflare Workers AI · ${provider.model}`
                  : provider.flavor === "gemini"
                    ? [
                        `Gemini · ${provider.model}`,
                        provider.aspectRatio ? `画幅 ${provider.aspectRatio}` : undefined,
                        provider.baseURL,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : provider.flavor === "openrouter"
                      ? [
                          `OpenRouter · ${provider.model}`,
                          provider.aspectRatio ? `画幅 ${provider.aspectRatio}` : undefined,
                          provider.quality ? `画质 ${provider.quality}` : undefined,
                          typeof provider.extra?.complexity === "string" &&
                          provider.extra.complexity.trim()
                            ? `复杂度 ${provider.extra.complexity}`
                            : undefined,
                          typeof provider.extra?.resolution === "string" &&
                          provider.extra.resolution.trim()
                            ? `分辨率 ${provider.extra.resolution}`
                            : undefined,
                          provider.baseURL,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : [
                          provider.model,
                          provider.size,
                          provider.quality ? `画质 ${provider.quality}` : undefined,
                          typeof provider.extra?.complexity === "string" &&
                          provider.extra.complexity.trim()
                            ? `复杂度 ${provider.extra.complexity}`
                            : undefined,
                          provider.baseURL,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
              </div>
              {provider.flavor === "cloudflare" && provider.accountId && (
                <div className="provider-meta">Account ID：{provider.accountId}</div>
              )}
              <div className="provider-meta">{keyLabel(provider)}</div>
              {provider.kind === "image" && provider.model === "gpt-image-1" && (
                <div className="error">
                  提示：gpt-image-1 已停止官方支持，请点「编辑」切换至 gpt-image-2.6-sunburst。
                </div>
              )}
              {result && (
                <div className={result.ok ? "notice" : "error"}>
                  {result.message}
                  {result.models && result.models.length > 0
                    ? `：${result.models.slice(0, 5).join("、")}`
                    : ""}
                </div>
              )}
            </div>
            <div className="provider-actions">
              <button type="button" className="link-button" onClick={() => edit(provider)}>
                {provider.configured ? "编辑" : "填写密钥"}
              </button>
              <button
                type="button"
                className="link-button"
                disabled={busy || !provider.configured}
                onClick={() => void test(provider)}
              >
                测试连接
              </button>
              {provider.configured && !provider.isDefault && (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() => void makeDefault(provider)}
                >
                  设为默认
                </button>
              )}
              {provider.editable && (
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() => void remove(provider)}
                >
                  删除
                </button>
              )}
            </div>
          </div>
        );
      })}

      {draft && (
        <div className="provider-form">
          {!draft.id && (
            <label className="field">
              <span>服务商</span>
              <select value={draft.presetId} onChange={(event) => applyPreset(event.target.value)}>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
                <option value="custom">自定义</option>
              </select>
            </label>
          )}
          <div className="provider-form-grid">
            {!draft.id && draft.presetId === "custom" && kind === "image" && (
              <label className="field provider-field-wide">
                <span>接口协议</span>
                <select
                  value={draft.flavor}
                  onChange={(event) => {
                    const flavor = event.target.value as ProviderFlavor;
                    setDraft((previous) =>
                      previous
                        ? {
                            ...previous,
                            flavor,
                            baseURL:
                              flavor === "gemini" && !previous.baseURL
                                ? "https://generativelanguage.googleapis.com/v1beta"
                                : flavor === "openrouter" && !previous.baseURL
                                  ? "https://openrouter.ai/api/v1"
                                  : previous.baseURL,
                            model:
                              flavor === "gemini" && !previous.model
                                ? "gemini-2.5-flash-image"
                                : flavor === "openrouter" && !previous.model
                                  ? "openai/gpt-image-2.6-sunburst"
                                  : previous.model,
                            aspectRatio:
                              flavor === "openrouter" && !previous.aspectRatio
                                ? "9:16"
                                : previous.aspectRatio,
                            quality:
                              flavor === "openrouter" && !previous.quality
                                ? "medium"
                                : previous.quality,
                          }
                        : previous,
                    );
                  }}
                >
                  <option value="openai">OpenAI 兼容</option>
                  <option value="openrouter">OpenRouter 统一图像协议</option>
                  <option value="gemini">Google Gemini 原生（Nano Banana）</option>
                  <option value="cloudflare">Cloudflare Workers AI</option>
                </select>
              </label>
            )}
            <label className="field">
              <span>名称</span>
              <input
                value={draft.label}
                onChange={(event) =>
                  setDraft((previous) =>
                    previous ? { ...previous, label: event.target.value } : previous,
                  )
                }
              />
            </label>
            {kind === "image" && recommendedModelsForFlavor(draft.flavor) ? (
              <label className="field">
                <span>推荐模型</span>
                <select
                  value={
                    recommendedModelsForFlavor(draft.flavor)?.some(
                      (option) => option.value === draft.model,
                    )
                      ? draft.model
                      : "custom"
                  }
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value !== "custom") {
                      setDraft((previous) => (previous ? { ...previous, model: value } : previous));
                    }
                  }}
                >
                  {recommendedModelsForFlavor(draft.flavor)?.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                  <option value="custom">自定义模型名称</option>
                </select>
              </label>
            ) : null}
            <label className="field">
              <span>模型</span>
              <input
                placeholder={
                  draft.flavor === "gemini"
                    ? "例如 gemini-2.5-flash-image"
                    : draft.flavor === "openrouter"
                      ? "例如 openai/gpt-image-2.6-sunburst"
                      : "例如 gpt-image-1"
                }
                value={draft.model}
                onChange={(event) =>
                  setDraft((previous) =>
                    previous ? { ...previous, model: event.target.value } : previous,
                  )
                }
              />
            </label>
            {draft.flavor === "cloudflare" ? (
              <>
                <label className="field provider-field-wide">
                  <span>Account ID</span>
                  <input
                    placeholder="Cloudflare 账户 ID"
                    value={draft.accountId}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, accountId: event.target.value } : previous,
                      )
                    }
                  />
                </label>
                <p className="hint provider-field-wide">
                  API Token 与 Account ID 在 Cloudflare 控制台获取，免费档每天提供一定额度。
                  生图推荐 @cf/black-forest-labs/flux-1-schnell；部分账户无权使用 img2img
                  模型，遇到限制会自动退回文生图。
                </p>
              </>
            ) : (
              <label className="field provider-field-wide">
                <span>Base URL</span>
                <input
                  placeholder="https://api.example.com/v1"
                  value={draft.baseURL}
                  onChange={(event) =>
                    setDraft((previous) =>
                      previous ? { ...previous, baseURL: event.target.value } : previous,
                    )
                  }
                />
              </label>
            )}
            <label className="field provider-field-wide">
              <span>{draft.flavor === "cloudflare" ? "API Token" : "API Key"}</span>
              <input
                type="password"
                autoComplete="off"
                placeholder={keyPlaceholder}
                value={draft.apiKey}
                onChange={(event) =>
                  setDraft((previous) =>
                    previous ? { ...previous, apiKey: event.target.value } : previous,
                  )
                }
              />
            </label>
            {kind === "image" && (
              <>
                {draft.flavor === "openai" && (
                  <>
                    <label className="field">
                      <span>请求模式</span>
                      <select
                        value={draft.mode}
                        onChange={(event) =>
                          setDraft((previous) =>
                            previous
                              ? {
                                  ...previous,
                                  mode: event.target.value as Draft["mode"],
                                }
                              : previous,
                          )
                        }
                      >
                        <option value="generations">generations（文生图）</option>
                        <option value="edits">edits（带参考图）</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>
                        画质（quality）<em>可选</em>
                      </span>
                      <select
                        value={draft.quality}
                        onChange={(event) =>
                          setDraft((previous) =>
                            previous ? { ...previous, quality: event.target.value } : previous,
                          )
                        }
                      >
                        <option value="">默认</option>
                        {OPENAI_IMAGE_QUALITIES.map((quality) => (
                          <option key={quality} value={quality}>
                            {quality}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>
                        编辑规划复杂度（complexity）<em>试穿推荐 low 以锁定人脸与构图</em>
                      </span>
                      <select
                        value={draft.complexity}
                        onChange={(event) =>
                          setDraft((previous) =>
                            previous ? { ...previous, complexity: event.target.value } : previous,
                          )
                        }
                      >
                        {OPENAI_IMAGE_COMPLEXITIES.map((option) => (
                          <option key={option.value || "default"} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                        {draft.complexity &&
                          !OPENAI_IMAGE_COMPLEXITIES.some(
                            (option) => option.value === draft.complexity,
                          ) && <option value={draft.complexity}>{draft.complexity}</option>}
                      </select>
                    </label>
                  </>
                )}
                {draft.flavor === "openrouter" && (
                  <>
                    <label className="field">
                      <span>
                        画质（quality）<em>可选</em>
                      </span>
                      <select
                        value={draft.quality}
                        onChange={(event) =>
                          setDraft((previous) =>
                            previous ? { ...previous, quality: event.target.value } : previous,
                          )
                        }
                      >
                        <option value="">默认</option>
                        {OPENAI_IMAGE_QUALITIES.map((quality) => (
                          <option key={quality} value={quality}>
                            {quality}
                          </option>
                        ))}
                      </select>
                    </label>
                    {draft.model.trim().toLowerCase().startsWith("openai/") ? (
                      <label className="field">
                        <span>
                          编辑规划复杂度（complexity）<em>试穿推荐 low 以锁定人脸与构图</em>
                        </span>
                        <select
                          value={draft.complexity}
                          onChange={(event) =>
                            setDraft((previous) =>
                              previous ? { ...previous, complexity: event.target.value } : previous,
                            )
                          }
                        >
                          {OPENAI_IMAGE_COMPLEXITIES.map((option) => (
                            <option key={option.value || "default"} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                          {draft.complexity &&
                            !OPENAI_IMAGE_COMPLEXITIES.some(
                              (option) => option.value === draft.complexity,
                            ) && <option value={draft.complexity}>{draft.complexity}</option>}
                        </select>
                      </label>
                    ) : (
                      <label className="field">
                        <span>
                          分辨率（resolution）<em>可选</em>
                        </span>
                        <select
                          value={draft.resolution}
                          onChange={(event) =>
                            setDraft((previous) =>
                              previous ? { ...previous, resolution: event.target.value } : previous,
                            )
                          }
                        >
                          <option value="">默认</option>
                          {OPENROUTER_IMAGE_RESOLUTIONS.map((res) => (
                            <option key={res} value={res}>
                              {res}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </>
                )}
                {draft.flavor === "gemini" || draft.flavor === "openrouter" ? (
                  <label className="field">
                    <span>
                      画幅（aspectRatio）<em>可选</em>
                    </span>
                    <select
                      value={draft.aspectRatio}
                      onChange={(event) =>
                        setDraft((previous) =>
                          previous ? { ...previous, aspectRatio: event.target.value } : previous,
                        )
                      }
                    >
                      <option value="">自动匹配</option>
                      {GEMINI_ASPECT_RATIOS.map((ratio) => (
                        <option key={ratio} value={ratio}>
                          {ratio}
                        </option>
                      ))}
                      {draft.aspectRatio &&
                        !(GEMINI_ASPECT_RATIOS as readonly string[]).includes(
                          draft.aspectRatio,
                        ) && <option value={draft.aspectRatio}>{draft.aspectRatio}</option>}
                    </select>
                  </label>
                ) : (
                  <label className="field">
                    <span>
                      尺寸<em>可选</em>
                    </span>
                    <input
                      list="openai-image-sizes"
                      placeholder="1024x1536"
                      value={draft.size}
                      onChange={(event) =>
                        setDraft((previous) =>
                          previous ? { ...previous, size: event.target.value } : previous,
                        )
                      }
                    />
                    <datalist id="openai-image-sizes">
                      {OPENAI_IMAGE_SIZES.map((size) => (
                        <option key={size} value={size} />
                      ))}
                    </datalist>
                  </label>
                )}
                <label className="provider-check provider-field-wide">
                  <input
                    type="checkbox"
                    checked={draft.sharedText}
                    onChange={(event) =>
                      setDraft((previous) =>
                        previous ? { ...previous, sharedText: event.target.checked } : previous,
                      )
                    }
                  />
                  <span>这个生图模型同时支持文本分析，可复用为文本 API</span>
                </label>
              </>
            )}
          </div>
          {draft.makeDefault ? (
            <p className="hint">当前已是默认{meta.title.replace("模型", "")}服务。</p>
          ) : (
            <label className="provider-check">
              <input
                type="checkbox"
                checked={draft.makeDefault}
                onChange={(event) =>
                  setDraft((previous) =>
                    previous ? { ...previous, makeDefault: event.target.checked } : previous,
                  )
                }
              />
              <span>{meta.makeDefaultLabel}</span>
            </label>
          )}
          <p className="hint">密钥保存在本机 secrets.json，页面只显示掩码，不会回显完整内容。</p>
          <div className="actions">
            <button type="button" className="button" disabled={busy} onClick={() => void submit()}>
              保存
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              取消
            </button>
            {draft.id && draft.keySource === "settings" && (
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => void clearKey()}
              >
                清除已保存密钥
              </button>
            )}
          </div>
        </div>
      )}

      {notice && <p className="notice">{notice}</p>}
    </div>
  );
}

export function SettingsPage() {
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setProviders(await listProviders());
      setError("");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section className="section">
      <h2>设置</h2>
      <p className="hint">
        在这里填写生图、文本与视频服务。密钥只保存在本机 ~/.my-freestyle/secrets.json，
        不会上传或提交到 Git；保存后立即生效，无需重启服务。
      </p>

      {loading && <p className="status-text">正在读取…</p>}
      {!loading && error && (
        <div className="error-card">
          <div>
            <strong>加载服务配置失败</strong>
            <p className="error">{error}</p>
          </div>
          <button type="button" className="button secondary" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      )}

      {!loading && !error && (
        <>
          <ProviderSection kind="image" providers={providers} onChange={setProviders} />
          <ProviderSection kind="text" providers={providers} onChange={setProviders} />
          <ProviderSection kind="video" providers={providers} onChange={setProviders} />
        </>
      )}
    </section>
  );
}
