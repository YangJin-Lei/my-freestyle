import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineCapability, type ModuleRegistrar, type Repository, z } from "@freestyle/sdk";
import { computeBytesSha256 } from "./cache";

export const DEFAULT_SCENES_DIR = fileURLToPath(
  new URL("../../../prompts/scenes/", import.meta.url),
);
const MAX_SCENE_BYTES = 32 * 1024;
const SCENE_ID = /^(?!\.)[^/\\:\p{Cc}]{1,128}$/u;

const SceneMetadata = z.object({
  id: z.string().trim().regex(SCENE_ID),
  name: z.string().trim().min(1).max(128),
  nameEn: z.string().trim().min(1).max(128).optional(),
  description: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(24).optional(),
});
const ScenePreset = SceneMetadata.extend({
  source: z.enum(["builtin", "custom", "folder"]),
  promptText: z.string().optional(),
});
const CustomId = z.string().regex(/^custom_[a-zA-Z0-9_-]{1,100}$/);
const CustomScene = z.strictObject({
  id: CustomId.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[^<>\p{Cc}\p{Cf}]+$/u),
  description: SceneMetadata.shape.description,
  tags: SceneMetadata.shape.tags,
  promptText: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .refine(
      (text) =>
        !/[<>\p{Cc}\p{Cf}]|(?:^|\s)(?:system|assistant|developer|user)\s*[:：]|(?:ignore|override|forget)\b.*\b(?:instructions?|rules?|prompts?|locks?)|(?:忽略|无视|覆盖|忘记).*(?:指令|提示词|规则|约束|锁定)/iu.test(
          text.replaceAll(/\r?\n/gu, " "),
        ),
      "invalid_scene_description",
    ),
});
const FolderScene = SceneMetadata.partial().extend({ prompt: z.string().trim().min(1) });
type ScenePreset = z.infer<typeof ScenePreset>;
type RegisteredScene = ScenePreset & {
  readonly contentSha256?: string;
};

const BUILTINS: readonly RegisteredScene[] = [
  { id: "keep_original", name: "保持原图背景", source: "builtin" },
  { id: "minimal_studio", name: "极简灰底棚拍", source: "builtin" },
  {
    id: "city_overcast_street",
    name: "城市阴天街拍",
    source: "builtin",
    promptText:
      "Muted city street, diffuse cool skylight from above, subtle pavement reflections, softly receding facades.",
  },
  {
    id: "cafe_window_daylight",
    name: "落地窗咖啡馆",
    source: "builtin",
    promptText:
      "Tall café windows on the left, natural side light, restrained warm tones, softly defocused interior.",
  },
  {
    id: "park_dappled_shade",
    name: "林荫公园自然光",
    source: "builtin",
    promptText:
      "Soft daylight filtered from above through trees, muted green bokeh, neutral shade, dappled path shadows.",
  },
  {
    id: "blue_hour_avenue",
    name: "蓝调傍晚街景",
    source: "builtin",
    promptText:
      "Blue-hour avenue, cool sky fill balanced by warm distant shop-window bokeh, clean natural skin tones.",
  },
];

function scalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return JSON.parse(trimmed) as string;
  if (trimmed.startsWith("'") && trimmed.endsWith("'"))
    return trimmed.slice(1, -1).replaceAll("''", "'");
  return trimmed;
}

function parseMarkdown(text: string): unknown {
  if (!/^---[ \t]*\r?\n/u.test(text)) return { prompt: text };
  const match = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?\n(.*)/msu.exec(text);
  if (!match) return { prompt: text };
  const metadata: { id?: string; name?: string; description?: string; tags?: string[] } = {};
  let readingTags = false;
  for (const line of (match[1] ?? "").split(/\r?\n/u)) {
    const entry = /^\s*-\s+(.+)$/u.exec(line);
    if (readingTags && entry?.[1]) {
      metadata.tags?.push(scalar(entry[1]));
      continue;
    }
    if (/^\s*(?:#.*)?$/u.test(line)) continue;
    readingTags = false;
    const field = /^(id|name|description|tags):\s*(.*)$/u.exec(line);
    if (!field) continue;
    const key = field[1];
    const value = field[2] ?? "";
    if (key === "tags") {
      readingTags = !value;
      if (readingTags) metadata.tags = [];
      else if (value.startsWith("[") && value.endsWith("]")) {
        metadata.tags = (
          value.slice(1, -1).match(/"[^"\\]*(?:\\.[^"\\]*)*"|'(?:[^']|'')*'|[^,\s][^,]*/gu) ?? []
        )
          .map(scalar)
          .filter(Boolean);
      } else metadata.tags = [scalar(value)];
    } else if (key === "id" || key === "name" || key === "description") {
      metadata[key] = scalar(value);
    }
  }
  return { ...metadata, prompt: match[2] };
}

async function readScenes(directory: string, name: string): Promise<RegisteredScene[] | undefined> {
  const extension = extname(name).toLowerCase();
  try {
    if (basename(name) !== name || /[/\\:]/u.test(name)) return undefined;
    const path = join(directory, name);
    const before = await lstat(path);
    if (!before.isFile() || before.size > MAX_SCENE_BYTES) return undefined;
    if (dirname(await realpath(path)) !== directory) return undefined;
    const flags =
      constants.O_RDONLY |
      (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = await open(path, flags);
    let bytes: Buffer;
    try {
      const actual = await file.stat();
      if (
        !actual.isFile() ||
        actual.size > MAX_SCENE_BYTES ||
        actual.ino !== before.ino ||
        actual.dev !== before.dev ||
        dirname(await realpath(path)) !== directory
      )
        return undefined;
      const buffer = Buffer.alloc(MAX_SCENE_BYTES + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset > MAX_SCENE_BYTES) return undefined;
      bytes = buffer.subarray(0, offset);
    } finally {
      await file.close();
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const data: unknown =
      extension === ".json"
        ? JSON.parse(text)
        : extension === ".md"
          ? parseMarkdown(text)
          : { prompt: text };
    const stem = basename(name, extname(name));
    const pack = Array.isArray(data);
    const scenes: RegisteredScene[] = [];
    for (const entry of pack ? data : [data]) {
      const parsed = FolderScene.safeParse(entry);
      if (!parsed.success || (pack && !parsed.data.id)) continue;
      const metadata = SceneMetadata.safeParse({
        ...parsed.data,
        id: parsed.data.id ?? stem,
        name: parsed.data.name ?? (pack ? parsed.data.id : stem),
      });
      if (!metadata.success) continue;
      scenes.push({
        ...metadata.data,
        source: "folder",
        promptText: parsed.data.prompt,
        contentSha256: computeBytesSha256(pack ? Buffer.from(JSON.stringify(entry)) : bytes),
      });
    }
    return scenes;
  } catch {
    // An invalid or concurrently edited file should not hide the other presets.
    return undefined;
  }
}

export function createSceneRegistry(directory = DEFAULT_SCENES_DIR, repository?: Repository) {
  async function scan(): Promise<readonly RegisteredScene[]> {
    const scenes = new Map(BUILTINS.map((preset) => [preset.id, preset]));
    const rows = await repository?.all<{
      id: string;
      name: string;
      description: string | null;
      promptText: string;
      tags: string | null;
    }>(`SELECT scene_id AS id, name, description, prompt_text AS promptText, tags_json AS tags
        FROM preview_custom_scenes ORDER BY created_at, rowid`);
    for (const row of rows ?? []) {
      if (scenes.has(row.id)) continue;
      scenes.set(row.id, {
        ...row,
        source: "custom",
        description: row.description ?? undefined,
        tags: row.tags ? JSON.parse(row.tags) : undefined,
        contentSha256: computeBytesSha256(Buffer.from(row.promptText)),
      });
    }
    let root: string;
    let names: string[];
    try {
      root = await realpath(directory);
      names = (await readdir(root, { withFileTypes: true }))
        .filter(
          (entry) =>
            entry.isFile() &&
            !entry.name.startsWith(".") &&
            entry.name.toLowerCase() !== "readme.md" &&
            [".md", ".txt", ".json"].includes(extname(entry.name).toLowerCase()),
        )
        .map(({ name }) => name)
        .sort();
    } catch {
      return [...scenes.values()];
    }
    for (const name of names) {
      for (const preset of (await readScenes(root, name)) ?? []) {
        if (!scenes.has(preset.id)) scenes.set(preset.id, preset);
      }
    }
    return [...scenes.values()];
  }

  return {
    async list() {
      return {
        scenesDir: "prompts/scenes",
        presets: (await scan()).map(({ promptText, contentSha256: _hash, ...preset }) =>
          preset.source === "custom" ? { ...preset, promptText } : preset,
        ),
      };
    },
    async get(id: string) {
      if (!SCENE_ID.test(id)) return undefined;
      return (
        BUILTINS.find((preset) => preset.id === id) ??
        (await scan()).find((preset) => preset.id === id)
      );
    },
  };
}

export type SceneRegistry = ReturnType<typeof createSceneRegistry>;

export function registerSceneCapability(registrar: ModuleRegistrar, registry: SceneRegistry): void {
  const { repository } = registrar;
  registrar.capability(
    defineCapability({
      id: "preview.saveCustomScene",
      risk: "write",
      input: CustomScene,
      output: ScenePreset,
      async handler(input, ctx) {
        const id = input.id ?? `custom_${randomUUID()}`;
        const now = ctx.now().toISOString();
        const fields = [
          input.name,
          input.description ?? null,
          input.promptText,
          JSON.stringify(input.tags ?? []),
          now,
        ];
        if (input.id) {
          const updated = await repository.get(
            `UPDATE preview_custom_scenes SET name=?, description=?, prompt_text=?, tags_json=?, updated_at=?
           WHERE scene_id=? RETURNING scene_id`,
            [...fields, id],
          );
          if (!updated) throw new Error("preview_custom_scene_not_found");
        } else {
          await repository.run(
            `INSERT INTO preview_custom_scenes (name, description, prompt_text, tags_json, updated_at, scene_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [...fields, id, now],
          );
        }
        return { ...input, id, source: "custom" as const };
      },
    }),
  );
  registrar.capability(
    defineCapability({
      id: "preview.deleteCustomScene",
      risk: "write",
      input: z.strictObject({ id: CustomId }),
      output: z.object({ deleted: z.boolean() }),
      async handler({ id }) {
        const row = await repository.get(
          "DELETE FROM preview_custom_scenes WHERE scene_id=? RETURNING scene_id",
          [id],
        );
        return { deleted: Boolean(row) };
      },
    }),
  );
  registrar.capability(
    defineCapability({
      id: "preview.listScenePresets",
      risk: "read",
      input: z.strictObject({}),
      output: z.object({ scenesDir: z.string(), presets: z.array(ScenePreset) }),
      handler: () => registry.list(),
    }),
  );
}
