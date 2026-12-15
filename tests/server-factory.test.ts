import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildImageGenerator } from "../apps/server/src/image-factory";
import {
  createAssetStore,
  createJobStore,
  openDatabase,
  platformMigrations,
  type ResolvedProvider,
  runMigrations,
} from "../packages/platform/src/index";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("server buildImageGenerator", () => {
  it("按 gemini / openai / cloudflare flavor 装配对应适配器并透传参数", async () => {
    const dir = await mkdtemp(join(tmpdir(), "freestyle-factory-"));
    tempDirs.push(dir);
    const db = openDatabase(":memory:");
    runMigrations(db, [{ id: "platform", migrations: platformMigrations }], {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    });
    const assets = createAssetStore(db, dir);
    const jobStore = createJobStore(db);

    const requests: Array<{ url: string; body: string; adapterId: string; classes: number }> = [];
    const createAuditedFetch =
      (adapterId: string, dataClasses: readonly string[]): typeof fetch =>
      async (input, init) => {
        const url = typeof input === "string" ? input : String(input);
        requests.push({
          url,
          body: typeof init?.body === "string" ? init.body : "",
          adapterId,
          classes: dataClasses.length,
        });
        if (url.includes(":generateContent")) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [{ inlineData: { mimeType: "image/png", data: "AQID" } }],
                    },
                  },
                ],
              }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: [{ b64_json: "AQID" }] }),
        } as unknown as Response;
      };

    const geminiProvider: ResolvedProvider = {
      id: "google",
      kind: "image",
      label: "Google Gemini",
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-3.1-flash-image-preview",
      flavor: "gemini",
      apiKey: "gem-key",
      apiKeyEnv: "GEMINI_API_KEY",
      mode: "generations",
      referenceField: "image",
      aspectRatio: "9:16",
      extra: {},
      sharedText: false,
      source: "settings",
    };

    const geminiGen = buildImageGenerator(geminiProvider, {
      assets,
      jobStore,
      createAuditedFetch,
    });
    const geminiImages = await geminiGen.generate({ prompt: "hair preview", tier: 1 });
    expect(geminiImages).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent",
    );
    expect(JSON.parse(requests[0]?.body ?? "{}")).toMatchObject({
      generationConfig: { imageConfig: { aspectRatio: "9:16" } },
    });
    expect(requests[0]?.classes).toBeGreaterThan(0);

    const openaiProvider: ResolvedProvider = {
      id: "openai",
      kind: "image",
      label: "OpenAI",
      baseURL: "https://api.openai.com/v1",
      model: "gpt-image-1",
      flavor: "openai",
      apiKey: "oa-key",
      apiKeyEnv: "OPENAI_API_KEY",
      mode: "generations",
      referenceField: "image",
      size: "1024x1536",
      quality: "high",
      extra: {},
      sharedText: false,
      source: "settings",
    };

    const openaiGen = buildImageGenerator(openaiProvider, {
      assets,
      jobStore,
      createAuditedFetch,
    });
    const openaiImages = await openaiGen.generate({ prompt: "outfit preview", tier: 1 });
    expect(openaiImages).toHaveLength(1);
    expect(requests[1]?.url).toBe("https://api.openai.com/v1/images/generations");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({
      model: "gpt-image-2.6-sunburst",
      size: "1024x1536",
      quality: "high",
    });

    db.close();
  });
});
