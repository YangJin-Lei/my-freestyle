import { useState } from "react";
import {
  deleteCustomScene,
  type LookMode,
  listScenePresets,
  type ScenePresetItem,
  saveCustomScene,
} from "../../api";
import { type I18nKey, useI18n } from "../../lib/i18n";

const names: Record<string, I18nKey> = {
  keep_original: "studio.poses.scenePreserveOriginal",
  minimal_studio: "studio.poses.sceneMinimalGrey",
  city_overcast_street: "studio.look.city_overcast_street",
  cafe_window_daylight: "studio.look.cafe_window_daylight",
  park_dappled_shade: "studio.look.park_dappled_shade",
  blue_hour_avenue: "studio.look.blue_hour_avenue",
};
export interface SceneControls {
  freestyle: boolean;
  setFreestyle: (enabled: boolean) => void;
  mode: LookMode;
  setMode: (mode: LookMode) => void;
  presets: readonly ScenePresetItem[];
  selected: string;
  select: (id: string) => void;
  replace: (items: ScenePresetItem[]) => void;
  canGenerate: boolean;
  chaining: boolean;
  busy: boolean;
}
export function StudioScenes({ controls: c }: { controls: SceneControls }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const groups = new Map<string, string>();
  const scenes = (["builtin", "custom", "folder"] as const).flatMap((source) =>
    c.presets
      .filter((scene) => scene.source === source)
      .map((scene) => {
        const key = source === "builtin" ? names[scene.id] : undefined;
        const label = key ? t(key) : locale === "en-US" ? (scene.nameEn ?? scene.name) : scene.name;
        const series =
          source === "folder" ? scene.tags?.find((tag) => tag.startsWith("系列:")) : undefined;
        const [zh, en] = series?.slice(3).split("/") ?? [];
        const category = series ?? source;
        groups.set(category, (locale === "en-US" ? en || zh : zh) || t(`studio.scenes.${source}`));
        return { scene, label, category };
      }),
  );
  const selected = scenes.find((item) => item.scene.id === c.selected);
  const words = query.trim().toLowerCase().split(/\s+/);
  const results = scenes.filter(({ scene, label, category }) => {
    if (group && category !== group) return false;
    const text = [label, scene.name, scene.nameEn, scene.description, ...(scene.tags ?? [])]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const disabled = pending || c.busy;
  async function update(removeId?: string) {
    setPending(true);
    setError(false);
    try {
      let next = c.selected;
      let presets: ScenePresetItem[];
      if (removeId) {
        await deleteCustomScene(removeId);
        presets = c.presets.filter((s) => s.id !== removeId);
        if (removeId === next) next = "keep_original";
      } else {
        const saved = await saveCustomScene({ name: name.trim(), promptText: prompt.trim() });
        presets = [...c.presets, saved];
        next = saved.id;
        setName("");
        setPrompt("");
        setOpen(false);
      }
      const fresh = await listScenePresets().catch(() => undefined);
      c.replace(fresh ? [...fresh.presets] : presets);
      c.select(next);
      setQuery("");
      setGroup(removeId ? "" : "custom");
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="studio-section studio-scenes">
      <div className="studio-chips">
        {(["auto_pipeline", "subject_only"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            disabled={disabled}
            className={mode === c.mode ? "studio-chip active" : "studio-chip"}
            aria-pressed={c.mode === mode}
            onClick={() => c.setMode(mode)}
          >
            {t(`studio.look.${mode}`)}
          </button>
        ))}
      </div>
      <div className="studio-direction">
        {[false, true].map((enabled) => (
          <button
            key={String(enabled)}
            type="button"
            disabled={disabled}
            aria-pressed={c.freestyle === enabled}
            className={c.freestyle === enabled ? "studio-chip active" : "studio-chip"}
            onClick={() => c.setFreestyle(enabled)}
          >
            {t(enabled ? "studio.poses.ai_freestyle.label" : "studio.freestyle.manual")}
          </button>
        ))}
      </div>
      {c.freestyle ? (
        <div className="studio-freestyle-note">{t("studio.poses.ai_freestyle.description")}</div>
      ) : (
        <>
          <div className="studio-scene-heading">
            <span>
              {t("studio.poses.sceneLabel")} · <strong>{selected?.label}</strong>
            </span>
            <button
              type="button"
              className="studio-chip"
              aria-expanded={open}
              disabled={disabled}
              onClick={() => setOpen(!open)}
            >
              {t("studio.look.custom")}
            </button>
          </div>
          <div className="studio-scene-filters">
            <select
              className="studio-select"
              aria-label={t("studio.scenes.group")}
              value={group}
              onChange={(event) => setGroup(event.target.value)}
            >
              <option value="">
                {t("studio.scenes.all")} ({scenes.length})
              </option>
              {[...groups].map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <input
              className="studio-input"
              type="search"
              aria-label={t("studio.scenes.search")}
              placeholder={t("studio.scenes.search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="studio-scene-list" key={JSON.stringify([group, query])}>
            {results.map(({ scene, label }) => (
              <span key={scene.id} data-source={scene.source}>
                <button
                  type="button"
                  title={scene.description ?? scene.promptText ?? scene.tags?.slice(1).join(" · ")}
                  disabled={disabled}
                  aria-pressed={scene.id === c.selected}
                  className={scene.id === c.selected ? "studio-chip active" : "studio-chip"}
                  onClick={() => c.select(scene.id)}
                >
                  {label}
                </button>
                {scene.source === "custom" && (
                  <button
                    type="button"
                    aria-label={t("studio.look.delete", { name: scene.name })}
                    className="studio-chip"
                    disabled={disabled}
                    onClick={() => void update(scene.id)}
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
            {!results.length && (
              <button
                type="button"
                className="studio-chip"
                onClick={() => {
                  setQuery("");
                  setGroup("");
                }}
              >
                {t("studio.scenes.reset")}
              </button>
            )}
          </div>
          {open && (
            <form
              className="studio-section"
              onSubmit={(event) => {
                event.preventDefault();
                if (!disabled && name.trim() && prompt.trim()) void update();
              }}
            >
              <input
                className="studio-input"
                required
                maxLength={40}
                disabled={disabled}
                aria-label={t("studio.look.sceneName")}
                placeholder={t("studio.look.sceneName")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <textarea
                className="studio-input"
                required
                maxLength={600}
                disabled={disabled}
                aria-label={t("studio.look.prompt")}
                placeholder={t("studio.look.prompt")}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
              <button
                type="submit"
                className="studio-btn"
                disabled={disabled || !name.trim() || !prompt.trim()}
              >
                {t("studio.look.save")}
              </button>
            </form>
          )}
          {error && <span role="alert">{t("studio.look.sceneError")}</span>}
        </>
      )}
    </div>
  );
}
