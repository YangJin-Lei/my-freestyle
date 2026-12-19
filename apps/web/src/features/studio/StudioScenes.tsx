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
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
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
      <span className="studio-panel-note">{t("studio.poses.sceneLabel")}</span>
      <div className="studio-chips">
        {(["builtin", "custom", "folder"] as const).flatMap((source) =>
          c.presets
            .filter((scene) => scene.source === source)
            .map((scene) => {
              const key = source === "builtin" ? names[scene.id] : undefined;
              return (
                <span key={scene.id} data-source={source}>
                  <button
                    type="button"
                    title={scene.description ?? scene.promptText}
                    disabled={disabled}
                    aria-pressed={scene.id === c.selected}
                    className={scene.id === c.selected ? "studio-chip active" : "studio-chip"}
                    onClick={() => c.select(scene.id)}
                  >
                    {key ? t(key) : scene.name}
                  </button>
                  {source === "custom" && (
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
              );
            }),
        )}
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
    </div>
  );
}
