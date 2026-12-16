import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineCapability, type ModuleRegistrar, z } from "@freestyle/sdk";
import { computeBytesSha256 } from "./cache";

export const DEFAULT_SCENES_DIR = fileURLToPath(
  new URL("../../../prompts/scenes/", import.meta.url),
);
const MAX_SCENE_BYTES = 32 * 1024;
const SCENE_ID = /^(?!\.)[^/\\:\p{Cc}]{1,128}$/u;

const SceneMetadata = z.object({
  id: z.string().trim().regex(SCENE_ID),
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(24).optional(),
});
const ScenePreset = SceneMetadata.extend({ source: z.enum(["builtin", "folder"]) });
const FolderScene = SceneMetadata.partial().extend({ prompt: z.string().trim().min(1) });
type ScenePreset = z.infer<typeof ScenePreset>;
type RegisteredScene = ScenePreset & {
  readonly promptText?: string;
  readonly contentSha256?: string;
};

const BUILTINS: readonly RegisteredScene[] = [
  { id: "keep_original", name: "保持原图背景", source: "builtin" },
  { id: "minimal_studio", name: "极简灰底棚拍", source: "builtin" },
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

async function readScene(directory: string, name: string): Promise<RegisteredScene | undefined> {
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
    const parsed = FolderScene.parse(
      extension === ".json"
        ? JSON.parse(text)
        : extension === ".md"
          ? parseMarkdown(text)
          : { prompt: text },
    );
    const stem = basename(name, extname(name));
    const metadata = SceneMetadata.parse({
      ...parsed,
      id: parsed.id ?? stem,
      name: parsed.name ?? stem,
    });
    return {
      ...metadata,
      source: "folder",
      promptText: parsed.prompt,
      contentSha256: computeBytesSha256(bytes),
    };
  } catch {
    // An invalid or concurrently edited file should not hide the other presets.
    return undefined;
  }
}

export function createSceneRegistry(directory = DEFAULT_SCENES_DIR) {
  async function scan(): Promise<readonly RegisteredScene[]> {
    const scenes = new Map(BUILTINS.map((preset) => [preset.id, preset]));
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
      const preset = await readScene(root, name);
      if (preset && !scenes.has(preset.id)) scenes.set(preset.id, preset);
    }
    return [...scenes.values()];
  }

  return {
    async list() {
      return {
        scenesDir: "prompts/scenes",
        presets: (await scan()).map(
          ({ promptText: _prompt, contentSha256: _hash, ...preset }) => preset,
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
