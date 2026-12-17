import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { expect, it, onTestFinished } from "vitest";
import { createFitEvaluator } from "../apps/server/src/adapters/fit-evaluator";
import {
  type FitEvaluatorPort,
  ImageCap,
  type ImageGenerator,
  type ImageRequest,
  PreviewGenerateResult,
  RecordPreferenceResult,
  UserPreferenceProfile,
} from "../packages/core/src/index";
import { createHttpApp } from "../packages/interface-http/src/index";
import { previewFixture } from "../packages/module-preview/test/preview-fixture";
import { createConfirmationIssuer } from "../packages/platform/src/index";

async function localEvaluator(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing test address");
  return `http://localhost:${address.port}`;
}

function generator(requests: ImageRequest[]): ImageGenerator {
  return {
    id: "stub",
    capabilities: new Set([ImageCap.ReferenceImages]),
    dataLeavesDevice: false,
    dataClasses: new Set(),
    async generate(request) {
      requests.push(request);
      return [
        { mime: "image/png", base64: Buffer.from(`image-${requests.length}`).toString("base64") },
      ];
    },
    submit: async () => {
      throw new Error("unexpected submit");
    },
    poll: async () => {
      throw new Error("unexpected poll");
    },
  };
}

it("allows face and contact-sheet responses beyond the old four-second default", async () => {
  const baseUrl = await localEvaluator((request, response) => {
    request.resume();
    setTimeout(() => {
      if (request.url === "/v1/face/compare") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            candidates: [{ variantIndex: 0, faceEngine: "arcface", faceScore: 92 }],
          }),
        );
      } else {
        response.setHeader("content-type", "image/png");
        response.end("mock-png");
      }
    }, 4_100);
  });
  const evaluator = createFitEvaluator({ baseUrl, enabled: true });
  const image = { mime: "image/png", imageBase64: "AQID" };
  const [faces, sheet] = await Promise.all([
    evaluator?.compareFaces?.({ subject: image, candidates: [{ ...image, assetId: "candidate" }] }),
    evaluator?.renderContactSheet?.({
      stage: "pose",
      subject: image,
      candidates: [{ ...image, variantIndex: 0 }],
    }),
  ]);
  expect(faces).toMatchObject({ available: true, candidates: [{ faceEngine: "arcface" }] });
  expect(sheet).toEqual({ pngBase64: Buffer.from("mock-png").toString("base64") });
}, 10_000);

const objective = {
  overall: 82.7,
  backgroundStability: 86,
  faceStability: 81,
  verdict: "stable",
  notes: [],
};
const feedback = {
  batchId: "batch",
  stage: "apparel",
  winnerAssetId: "winner",
  loserAssetId: "loser",
  winnerVariantIndex: 1,
  category: "top",
  selectedSize: "M",
  fit: "relaxed",
  garmentLengthCm: 65,
  garmentChestCm: 108,
  reasons: ["better_fit", "accurate_length", "better_fit"],
  complexity: "low",
};

it("uses the evaluator HTTP wire protocol and preserves A at the top when B scores higher", async () => {
  const seen: { path?: string; method?: string; body: unknown }[] = [];
  const baseUrl = await localEvaluator(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    seen.push({
      path: request.url,
      method: request.method,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        request.url === "/v1/score/candidates"
          ? {
              scores: [
                { ...objective, variantIndex: 0, badge: "objectively_stabler" },
                { ...objective, variantIndex: 1, overall: 85.7 },
              ],
              recommendedVariantIndex: 1,
            }
          : {
              totalSelections: 1,
              source: "python_evaluator",
              chestEaseBiasCm: 18,
              lengthBiasCm: -20,
              preferredFit: "relaxed",
              topReasons: [{ code: "better_fit", count: 1 }],
              summaryZh: "宽松",
              summaryEn: "Relaxed",
            },
      ),
    );
  });
  const evaluator = createFitEvaluator({ baseUrl, enabled: true, timeoutMs: 1000 });
  const { assets, call } = await previewFixture(undefined, {
    ImageGenerator: generator([]),
    FitEvaluatorPort: evaluator,
  });
  const source = await assets.put(Buffer.from("source"), "image/png");
  const product = await assets.put(Buffer.from("garment-reference"), "image/jpeg");
  const result = PreviewGenerateResult.parse(
    await call("preview.generate", {
      scene: "apparel",
      subjectAssetId: source.id,
      referenceAssetIds: [product.id],
      candidateCount: 2,
    }),
  );
  expect(result).toMatchObject({
    status: "succeeded",
    evaluatorStatus: "scored",
    recommendedVariantIndex: 1,
    candidates: [
      { variantIndex: 0, objectiveScore: objective },
      { variantIndex: 1, objectiveScore: { overall: 85.7, badge: "objectively_stabler" } },
    ],
  });
  if (result.status !== "succeeded") throw new Error("expected successful preview");
  expect(result.assetId).toBe(result.candidates[0]?.assetId);
  expect(result.candidates[0]?.objectiveScore).not.toHaveProperty("badge");
  expect(seen[0]).toMatchObject({
    path: "/v1/score/candidates",
    method: "POST",
    body: {
      stage: "apparel",
      batchId: result.batchId,
      subjectBase64: Buffer.from("source").toString("base64"),
      garmentBase64: Buffer.from("garment-reference").toString("base64"),
      candidates: [{ variantIndex: 0, imageBase64: expect.any(String) }, { variantIndex: 1 }],
    },
  });
  const profile = RecordPreferenceResult.parse(
    await call("preview.recordPreference", feedback),
  ).profile;
  expect(profile).toMatchObject({
    source: "python_evaluator",
    chestEaseBiasCm: 8,
    lengthBiasCm: -5,
  });
  expect(seen[1]).toMatchObject({
    path: "/v1/preferences/summarize",
    method: "POST",
    body: {
      category: "top",
      records: [{ createdAt: expect.any(Number), reasons: ["better_fit", "accurate_length"] }],
    },
  });
});

it("summarizes the most recent 200 selections and reports the full SQLite count", async () => {
  const received: number[] = [];
  const evaluator: FitEvaluatorPort = {
    scoreCandidates: async () => undefined,
    summarizePreferences: async ({ feedback: records }) => {
      received.push(...records.map(({ batchId }) => Number(batchId)));
      return undefined;
    },
  };
  const { call, db } = await previewFixture(undefined, { FitEvaluatorPort: evaluator });
  const insert = db.prepare("INSERT INTO preview_preference_feedback VALUES (?, ?, ?, ?, ?, ?)");
  db.transaction(() => {
    for (let index = 0; index < 205; index++) {
      const batchId = String(index);
      insert.run(
        `feedback-${batchId}`,
        batchId,
        "apparel",
        "top",
        new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        JSON.stringify({ ...feedback, batchId, reasons: ["better_fit"] }),
      );
    }
  })();
  expect(await call("preview.getPreferenceProfile", {})).toMatchObject({
    totalSelections: 205,
    source: "ts_fallback",
    topReasons: [{ code: "better_fit", count: 200 }],
  });
  expect(received).toHaveLength(200);
  expect([received[0], received.at(-1)]).toEqual([204, 5]);
});

it("degrades to unscored results on evaluator timeouts and rejects public evaluator addresses", async () => {
  const baseUrl = await localEvaluator((request) => request.resume());
  const evaluator = createFitEvaluator({ baseUrl, enabled: true, timeoutMs: 60 });
  const { assets, call } = await previewFixture(undefined, {
    ImageGenerator: generator([]),
    FitEvaluatorPort: evaluator,
  });
  const source = await assets.put(Buffer.from("source"), "image/png");
  expect(
    await call("preview.derivePose", {
      anchorResultAssetId: source.id,
      posePreset: "hands_in_pockets",
    }),
  ).toMatchObject({
    status: "succeeded",
    evaluatorStatus: "unavailable",
    candidates: [{ label: "A" }],
  });
  const profile = RecordPreferenceResult.parse(
    await call("preview.recordPreference", feedback),
  ).profile;
  expect(profile).toMatchObject({ source: "ts_fallback", preferredFit: "relaxed" });

  const publicEvaluator = createFitEvaluator({
    baseUrl: "http://8.8.8.8",
    enabled: true,
    timeoutMs: 1000,
  });
  await expect(publicEvaluator?.summarizePreferences({ feedback: [] })).resolves.toBeUndefined();
  expect(createFitEvaluator({ baseUrl, enabled: false, timeoutMs: 1000 })).toBeUndefined();
});

it("records local feedback without confirmation and injects the preference after three selections", async () => {
  const requests: ImageRequest[] = [];
  const { assets, call, db, registry, ctx } = await previewFixture(undefined, {
    ImageGenerator: generator(requests),
  });
  const subject = await assets.put(Buffer.from("subject"), "image/png");
  const input = { scene: "apparel", subjectAssetId: subject.id };
  const app = createHttpApp({
    registry,
    ctx,
    modules: [],
    packs: [],
    confirmations: createConfirmationIssuer(),
  });
  const post = (id: string, payload: unknown) =>
    app.request(`/api/capabilities/${id}`, {
      method: "POST",
      headers: { host: "127.0.0.1", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  for (let index = 0; index < 3; index++) {
    if (index === 2) {
      expect(await call("preview.generate", input)).toMatchObject({ status: "succeeded" });
      expect(requests[0]?.prompt).not.toContain("LOW PRIORITY PREFERENCE");
    }
    const response = await post("preview.recordPreference", {
      ...feedback,
      batchId: `batch-${index}`,
      prompt: "secret prompt",
      imageBase64: "secret image",
    });
    expect(response.status).toBe(200);
    expect(RecordPreferenceResult.parse(await response.json()).totalSelections).toBe(index + 1);
  }
  const profile = UserPreferenceProfile.parse(
    await call("preview.getPreferenceProfile", { category: "top" }),
  );
  expect(profile).toMatchObject({
    totalSelections: 3,
    source: "ts_fallback",
    preferredFit: "relaxed",
    preferredComplexity: "low",
    topReasons: [
      { code: "accurate_length", count: 3 },
      { code: "better_fit", count: 3 },
    ],
    promptHint: expect.any(String),
  });
  expect(profile.chestEaseBiasCm).toBeGreaterThan(0);
  const rows = db.prepare("SELECT feedback_json FROM preview_preference_feedback").all();
  expect(rows).toHaveLength(3);
  expect(JSON.stringify(rows)).not.toContain("secret");
  expect(await call("preview.estimate", input)).toMatchObject({ cacheHit: false });
  expect(await call("preview.generate", input)).toMatchObject({
    status: "succeeded",
    cached: false,
  });
  expect(requests[1]?.prompt.split("\n").at(-1)).toMatch(
    /LOW PRIORITY PREFERENCE .*measured garment length and shoulder anchors remain highest priority/,
  );
  expect(await call("preview.estimate", input)).toMatchObject({ cacheHit: true });
  const fingerprints = db.prepare("SELECT spec_json FROM preview_cache").all() as {
    spec_json: string;
  }[];
  expect(
    fingerprints.filter(({ spec_json }) => JSON.parse(spec_json).preferenceHintSha256),
  ).toHaveLength(1);
  expect(JSON.stringify(fingerprints)).not.toContain("favor a relaxed drape");
});
