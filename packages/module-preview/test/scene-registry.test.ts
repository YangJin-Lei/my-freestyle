import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageCap, type ImageGenerator } from "@freestyle/sdk";
import { expect, it, vi } from "vitest";
import { createSceneRegistry } from "../src/scene-registry";
import { previewFixture } from "./preview-fixture";

it("loads valid pack entries in order and invalidates only the edited scene", async () => {
  const { dir } = await previewFixture();
  const registry = createSceneRegistry(dir);
  const save = (prompt: string) =>
    writeFile(
      join(dir, "pack.json"),
      JSON.stringify([
        { id: "morning", name: "清晨", nameEn: "Morning", prompt },
        { prompt: "Missing ID" },
        { id: "../bad", prompt },
        { id: "morning", prompt: "Duplicate" },
        { id: "night", prompt: "Soft blue light." },
      ]),
    );
  await save("Soft daylight.");
  const { presets } = await registry.list();
  expect(presets.filter((s) => s.source === "folder")).toEqual([
    { id: "morning", name: "清晨", nameEn: "Morning", source: "folder" },
    { id: "night", name: "night", source: "folder" },
  ]);
  const morning = await registry.get("morning");
  const night = await registry.get("night");
  await save("Brighter daylight.");
  expect((await registry.get("morning"))?.contentSha256).not.toEqual(morning?.contentSha256);
  expect(await registry.get("night")).toEqual(night);
});

it("hot-reads top-level presets, skips invalid inputs and keeps the builtin order", async () => {
  const { dir } = await previewFixture();
  const scenes = join(dir, "scenes");
  await mkdir(scenes);
  await mkdir(join(scenes, "subdir"));
  await Promise.all([
    writeFile(join(scenes, "02 Scene.md"), "Keep the ground even."),
    writeFile(
      join(scenes, "01-tagged.md"),
      "---\nid: custom_a\nname: 'Scene A'\ndescription: A test\ntags:\n  - plain\n  - indoor\n---\nEven light.",
    ),
    writeFile(
      join(scenes, "03.json"),
      JSON.stringify({ name: "Scene C", tags: ["plain"], prompt: "Muted light." }),
    ),
    writeFile(join(scenes, "04.txt"), "Soft shadows."),
    writeFile(join(scenes, "README.md"), "Private instructions"),
    writeFile(join(scenes, ".hidden.txt"), "Private notes"),
    writeFile(join(scenes, "subdir", "nested.md"), "Nested notes"),
    writeFile(join(scenes, "bad.json"), JSON.stringify({ id: "../outside", prompt: "Invalid" })),
    writeFile(
      join(scenes, "duplicate.json"),
      JSON.stringify({ id: "keep_original", prompt: "Invalid" }),
    ),
    writeFile(join(scenes, "too-big.txt"), "a".repeat(32769)),
    writeFile(join(dir, "outside.md"), "Outside notes"),
  ]);
  const outside = join(dir, "outside");
  await mkdir(outside);
  await symlink(
    outside,
    join(scenes, "escape.md"),
    process.platform === "win32" ? "junction" : "dir",
  ).catch((error: NodeJS.ErrnoException) => {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
  });
  if (process.platform !== "win32")
    await symlink(join(dir, "outside.md"), join(scenes, "linked.md"));
  const registry = createSceneRegistry(scenes);
  const listing = await registry.list();
  expect(listing.scenesDir).toBe("prompts/scenes");
  expect(listing.presets.map(({ id }) => id)).toEqual([
    "keep_original",
    "minimal_studio",
    "city_overcast_street",
    "cafe_window_daylight",
    "park_dappled_shade",
    "blue_hour_avenue",
    "custom_a",
    "02 Scene",
    "03",
    "04",
  ]);
  expect(listing.presets[6]).toEqual({
    id: "custom_a",
    name: "Scene A",
    description: "A test",
    tags: ["plain", "indoor"],
    source: "folder",
  });
  expect(JSON.stringify(listing)).not.toContain(dir);
  expect(JSON.stringify(listing)).not.toContain("Even light.");
  await expect(registry.get("../outside")).resolves.toBeUndefined();
  await expect(registry.get("..\\outside")).resolves.toBeUndefined();
  await expect(registry.get("escape.md")).resolves.toBeUndefined();
  await expect(registry.get("02 Scene")).resolves.toMatchObject({
    promptText: "Keep the ground even.",
  });
  await expect(registry.get("03")).resolves.toMatchObject({ promptText: "Muted light." });
  await writeFile(
    join(scenes, "05.md"),
    '---\ntags: [plain, "soft, even light"]\n---\nSoft light.',
  );
  await expect(registry.get("05")).resolves.toMatchObject({ tags: ["plain", "soft, even light"] });
  expect((await createSceneRegistry(join(dir, "missing")).list()).presets).toHaveLength(6);
});

it("selects explicit backgrounds, re-quotes on edits and keeps raw text out of cache", async () => {
  const cwd = await previewFixture();
  const scenesDir = join(cwd.dir, "scenes");
  await mkdir(scenesDir);
  const sceneFile = join(scenesDir, "custom.md");
  await writeFile(sceneFile, "---\nname: First title\n---\nMuted daylight.");
  const generate = vi.fn<ImageGenerator["generate"]>().mockImplementation(async () => [
    {
      mime: "image/png",
      base64: Buffer.from(`pose-${generate.mock.calls.length}`).toString("base64"),
    },
  ]);
  const generator: ImageGenerator = {
    id: "test",
    model: "image",
    dataLeavesDevice: false,
    dataClasses: new Set(),
    capabilities: new Set([ImageCap.ReferenceImages]),
    generate,
    submit: async () => ({ id: "unused", adapterId: "test" }),
    poll: async () => ({ status: "pending" }),
  };
  const { call, assets, db } = await previewFixture({ scenesDir }, { ImageGenerator: generator });
  const anchor = await assets.put(Buffer.from("anchor"), "image/png");
  const pose = { anchorResultAssetId: anchor.id, posePreset: "three_quarter_turn" };
  const input = { ...pose, scenePresetId: "custom" };
  const derive = (payload: unknown) => call("preview.derivePose", payload);
  const estimate = (payload: unknown) => call("preview.estimatePose", payload);

  await expect(call("preview.listScenePresets", {})).resolves.toMatchObject({
    scenesDir: "prompts/scenes",
    presets: [
      { id: "keep_original" },
      { id: "minimal_studio" },
      { id: "city_overcast_street" },
      { id: "cafe_window_daylight" },
      { id: "park_dappled_shade" },
      { id: "blue_hour_avenue" },
      { id: "custom", name: "First title" },
    ],
  });
  const first = (await derive(input)) as { cacheKey: string; prompt: string };
  expect(first.prompt).toContain("Muted daylight.");
  expect(first.prompt).toContain(
    "Keep the locked garment dimensions and facial identity unchanged.",
  );
  await expect(estimate({ ...input, preserveBackground: false })).resolves.toMatchObject({
    cacheHit: true,
    cacheKey: first.cacheKey,
  });
  await writeFile(sceneFile, "---\nname: Renamed\n---\nMuted daylight.");
  await expect(estimate(input)).resolves.toMatchObject({ cacheHit: false });
  await expect(derive(input)).resolves.toMatchObject({
    status: "succeeded",
    cached: false,
    prompt: first.prompt,
  });
  await writeFile(sceneFile, "Bright diffuse light.");
  await expect(derive(input)).resolves.toMatchObject({
    status: "succeeded",
    cached: false,
    prompt: expect.stringContaining("Bright diffuse light."),
  });
  expect(generate).toHaveBeenCalledTimes(3);
  const rows = JSON.stringify(db.prepare("SELECT spec_json, prompt FROM preview_cache").all());
  expect(rows).toContain("sceneContentSha256");
  expect(rows).not.toMatch(/Muted daylight|Bright diffuse light|Renamed/u);

  await expect(
    derive({ ...pose, preserveBackground: false, scenePresetId: "keep_original" }),
  ).resolves.toMatchObject({
    prompt: expect.stringContaining("Keep Image 1's background"),
  });
  await expect(
    derive({ ...pose, preserveBackground: true, scenePresetId: "minimal_studio" }),
  ).resolves.toMatchObject({
    prompt: expect.stringContaining("minimal neutral-gray studio"),
  });
  await expect(derive({ ...pose, preserveBackground: false })).resolves.toMatchObject({
    prompt: expect.stringContaining("minimal neutral-gray studio"),
  });
  await expect(derive({ ...pose, scenePresetId: "../outside" })).resolves.toMatchObject({
    status: "failed",
    error: { code: "preview_scene_preset_not_found" },
  });
});
