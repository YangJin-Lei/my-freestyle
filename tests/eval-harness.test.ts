import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import { createFitEvaluator } from "../apps/server/src/adapters/fit-evaluator";
import { ImageCap, type ImageGenerator } from "../packages/core/src/index";
import { createHttpApp } from "../packages/interface-http/src/index";
import { previewFixture } from "../packages/module-preview/test/preview-fixture";
import { createConfirmationIssuer } from "../packages/platform/src/index";
import { compareRuns } from "../scripts/eval/compare";
import { imageDimensions } from "../scripts/eval/images";
import { RunSummary } from "../scripts/eval/report";
import { type EvalOptions, runEval } from "../scripts/eval/runner";
import { createVlmJudge, type JudgeVerdict, parseJudgeResponse } from "../scripts/eval/vlm-judge";

const key = "test-eval-secret-only-for-these-loopback-tests";
const judgeVerdict: JudgeVerdict = {
  no_brand_hallucination: true,
  lower_garment_preserved: true,
  hem_direction_correct: false,
  garment_details_faithful: true,
  no_limb_artifacts: true,
  face_visually_consistent: false,
  rootCauseNote: "The second garment hem overlaps the first, and its eyes appear redrawn.",
};

function png(width: number, height: number, tint = 0) {
  const fields = Buffer.alloc(13);
  fields.writeUInt32BE(width);
  fields.writeUInt32BE(height, 4);
  fields[8] = 8;
  fields[9] = 2;
  function chunk(type: string, data: Buffer) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "ascii");
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, checksum]);
  }
  const row = Buffer.alloc(width * 3 + 1, tint);
  row[0] = 0;
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", fields),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function localServer(
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
) {
  const server = createServer((request, response) => {
    void handler(request, response).catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock_server_address");
  return `http://127.0.0.1:${address.port}`;
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(response: ServerResponse, value: unknown) {
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(value));
}

async function fixture(options: { readonly evaluatorOffline?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "freestyle-eval-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const subject = png(800, 1000, 31);
  const output = png(850, 1000, 55);
  const crop = png(16, 16).toString("base64");
  await writeFile(join(root, "subject.png"), subject);
  await writeFile(join(root, "garment.png"), png(780, 900, 79));
  const evaluatorCalls: { url: string; body: unknown }[] = [];
  const chatCalls: unknown[] = [];
  const evaluatorUrl = await localServer(async (request, response) => {
    const url = request.url ?? "";
    const body = JSON.parse((await readBody(request)).toString("utf8")) as {
      candidates?: { variantIndex: number }[];
      stage?: string;
    };
    if (url === "/v1/chat/completions") {
      chatCalls.push(body);
      sendJson(response, { choices: [{ message: { content: JSON.stringify(judgeVerdict) } }] });
      return;
    }
    evaluatorCalls.push({ url, body });
    if (options.evaluatorOffline) {
      response.statusCode = 503;
      response.end();
      return;
    }
    const indices = body.candidates?.map(({ variantIndex }) => variantIndex) ?? [];
    if (url === "/v1/guide/compose") {
      sendJson(response, {
        imageBase64: png(800, 1000, 101).toString("base64"),
        mime: "image/png",
        width: 800,
        height: 1000,
      });
    } else if (url === "/v1/score/candidates") {
      sendJson(response, {
        scores: indices.map((variantIndex) => ({
          variantIndex,
          overall: variantIndex === 0 ? 85 : 65,
          backgroundStability: 92,
          faceStability: variantIndex === 0 ? 86 : 61.9,
          faceCosineSimilarity: variantIndex === 0 ? 0.54 : undefined,
          faceEngine: variantIndex === 0 ? "arcface" : "fallback",
          observedBottomY:
            body.stage === "apparel" ? (variantIndex === 0 ? 0.61 : null) : undefined,
          verdict: "acceptable",
          notes: [],
        })),
        hemDeltaComparison:
          indices.length === 2
            ? {
                targetDeltaNorm: 0.06,
                observedDeltaNorm: null,
                directionMatched: null,
                accuracyScore: null,
              }
            : undefined,
      });
    } else if (url === "/v1/face/compare") {
      sendJson(response, {
        subjectCropBase64: crop,
        candidates: indices.map((variantIndex) => ({
          variantIndex,
          faceEngine: "arcface",
          cosineSimilarity: variantIndex ? 0.7 : 0.54,
          faceScore: 75,
          alignedCropBase64: crop,
          landmarkDriftNorm: 0.08,
          toneShiftLab: null,
          sharpnessRatio: 0.99,
          verdict: "warn",
          warnings: ["face_identity_drift"],
        })),
      });
    } else if (url === "/v1/eval/contact-sheet") {
      const columns = 2 + indices.length;
      response.setHeader("content-type", "image/png");
      response.end(png(48 + columns * 600 + (columns - 1) * 16, 1297));
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  const generator = {
    id: "openai",
    model: "gpt-image-2.6-sunburst",
    capabilities: new Set([ImageCap.ReferenceImages, ImageCap.MultiReference]),
    dataLeavesDevice: false,
    dataClasses: new Set(),
    async generate() {
      generated++;
      return [
        {
          mime: "image/png",
          base64: (generated % 2 ? output : png(850, 1000, 66)).toString("base64"),
        },
      ];
    },
    submit: async () => {
      throw new Error("unexpected submit");
    },
    poll: async () => {
      throw new Error("unexpected poll");
    },
  } satisfies ImageGenerator;
  let generated = 0;
  const ctx = await previewFixture(undefined, {
    ImageGenerator: generator,
    FitEvaluatorPort: createFitEvaluator({ baseUrl: evaluatorUrl, enabled: true, timeoutMs: 1000 }),
  });
  const app = createHttpApp({
    ...ctx,
    modules: [],
    packs: [],
    confirmations: createConfirmationIssuer(),
    evalConfirmationKey: key,
  });
  const appCalls: string[] = [];
  const server = await localServer(async (request, response) => {
    const url = request.url ?? "/";
    appCalls.push(url);
    const body = request.method === "POST" ? new Uint8Array(await readBody(request)) : undefined;
    const result = await app.request(url, {
      method: request.method,
      headers: request.headers as Record<string, string>,
      body,
    });
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  });
  const sample = {
    id: "hem_delta_65_vs_76",
    title: "Hem delta",
    subject: { path: "subject.png" },
    garmentImage: { path: "garment.png" },
    garment: { selectedSize: "M", garmentLengthCm: 65, garmentShoulderCm: 44, garmentChestCm: 106 },
    compareGarment: {
      selectedSize: "L",
      garmentLengthCm: 76,
      garmentShoulderCm: 48,
      garmentChestCm: 114,
    },
    body: { heightCm: 172, shoulderCm: 43, chestCm: 94 },
    anchors: { headTopY: 0.05, footBottomY: 0.95, shoulderY: 0.22, waistY: 0.44 },
  };
  const dataset = join(root, "golden.json");
  const writeDataset = async (cases: readonly unknown[]) => {
    await writeFile(dataset, JSON.stringify({ version: 1, name: "Test", cases }));
  };
  await writeDataset([sample]);
  const evalOptions: EvalOptions = {
    dataset,
    live: false,
    server,
    evaluator: evaluatorUrl,
    maxCostUsd: 1,
    withVlmJudge: false,
    tag: "test",
  };
  const run = (overrides: Partial<EvalOptions> = {}, judge?: ReturnType<typeof createVlmJudge>) =>
    runEval({ ...evalOptions, ...overrides }, { outputRoot: root, confirmationKey: key, judge });
  return {
    api: ctx,
    sample,
    root,
    writeDataset,
    run,
    appCalls,
    evaluatorCalls,
    chatCalls,
    generated: () => generated,
    server,
    evaluatorUrl,
  };
}

it("defaults to quote-only and blocks low-resolution fixtures before any upload for that case", async () => {
  const harness = await fixture();
  await writeFile(join(harness.root, "thumbnail.png"), png(511, 1200));
  await harness.writeDataset([
    harness.sample,
    {
      ...harness.sample,
      id: "tiny",
      subject: { path: "thumbnail.png" },
    },
  ]);
  const { run } = await harness.run({ withVlmJudge: true });
  expect(run).toMatchObject({
    mode: "dry-run",
    reservedUsd: 0,
    quotedUsd: { max: 0.462 },
    cases: [
      {
        status: "quoted",
        warnings: [expect.stringContaining("780px")],
        steps: [{ submitted: false }],
      },
      {
        status: "blocked",
        warnings: expect.arrayContaining([expect.stringContaining("511px")]),
        steps: [],
      },
    ],
  });
  expect(harness.appCalls).toEqual([
    "/api/assets",
    "/api/assets",
    "/api/capabilities/preview.estimate",
  ]);
  expect(harness.generated()).toBe(0);
  expect(harness.evaluatorCalls).toEqual([]);
});

it("reserves the exact budget for the first live call and stops before a second confirmation", async () => {
  const harness = await fixture();
  await harness.writeDataset([
    harness.sample,
    { ...harness.sample, id: "next", notes: "different cache identity" },
    { ...harness.sample, id: "never" },
  ]);
  const { run, directory } = await harness.run({ live: true, maxCostUsd: 0.462 });
  expect(run.reservedUsd).toBe(0.462);
  expect(run.budgetStop).toEqual({ caseId: "next", step: "apparel", nextMaxUsd: 0.462 });
  expect(run.cases.map(({ status }) => status)).toEqual([
    "generated",
    "budget_exceeded",
    "pending",
  ]);
  expect(harness.appCalls.filter((path) => path === "/api/confirmations")).toHaveLength(1);
  expect(harness.appCalls.filter((path) => path.endsWith("/preview.generate"))).toHaveLength(1);
  expect(harness.generated()).toBe(2);
  const persisted = RunSummary.parse(
    JSON.parse(await readFile(join(directory, "summary.json"), "utf8")),
  );
  expect(persisted.budgetStop).toEqual(run.budgetStop);
  expect(await readFile(join(directory, "report.md"), "utf8")).toContain("预算熔断");
});

it("quotes and generates with both guide modes, including a matrix override", async () => {
  const harness = await fixture();
  await writeFile(join(harness.root, "guide.png"), png(800, 1000, 101));
  await harness.writeDataset([
    {
      ...harness.sample,
      compareGarment: undefined,
      forceRefresh: true,
      visualGuideMode: "client_composite",
      visualGuideImage: { path: "guide.png" },
    },
  ]);
  const client = await harness.run({ live: true });
  expect(client.run.cases[0]).toMatchObject({
    visualGuideMode: "client_composite",
    status: "generated",
    input: { visualGuide: { path: "guide.png" } },
    steps: [{ referenceImageCount: 3, submitted: true }],
  });
  expect(harness.evaluatorCalls.some(({ url }) => url === "/v1/guide/compose")).toBe(false);
  const auto = await harness.run({ live: true, visualGuideMode: "auto_server" });
  expect(auto.run.cases[0]).toMatchObject({
    visualGuideMode: "auto_server",
    status: "generated",
    steps: [{ referenceImageCount: 3, submitted: true }],
  });
  expect(harness.evaluatorCalls.filter(({ url }) => url === "/v1/guide/compose")).toHaveLength(2);
  expect(harness.generated()).toBe(2);
});

it("uses a fresh quote for pose and preserves the completed first stage when the pose budget is blocked", async () => {
  const harness = await fixture();
  await harness.writeDataset([
    {
      ...harness.sample,
      id: "pose",
      compareGarment: undefined,
      pose: { preset: "three_quarter_turn" },
    },
  ]);
  const dry = await harness.run();
  expect(dry.run.cases[0]?.steps.map(({ name, quoteOnly }) => [name, quoteOnly])).toEqual([
    ["apparel", undefined],
    ["pose", true],
  ]);
  expect(harness.generated()).toBe(0);
  const live = await harness.run({ live: true, maxCostUsd: 0.231 });
  expect(live.run.budgetStop).toMatchObject({ caseId: "pose", step: "pose" });
  expect(live.run.cases[0]?.steps[0]?.candidates).toHaveLength(1);
  expect(harness.appCalls).not.toContain("/api/capabilities/preview.derivePose");
  expect(harness.generated()).toBe(1);
  const cached = await harness.run({ live: true, maxCostUsd: 0.231 });
  expect(cached.run.cases[0]).toMatchObject({
    status: "generated",
    steps: [
      { cacheHit: true, quoteUsd: { max: 0 } },
      { name: "pose", submitted: true, diagnostics: [{ code: "face_identity_drift" }] },
    ],
  });
  expect(harness.appCalls).toContain("/api/capabilities/preview.derivePose");
  expect(harness.generated()).toBe(2);
  const poseScore = harness.evaluatorCalls.find(
    ({ url, body }) =>
      url === "/v1/score/candidates" && (body as { stage?: string }).stage === "pose",
  );
  const poseSheet = harness.evaluatorCalls.find(
    ({ url, body }) =>
      url === "/v1/eval/contact-sheet" && (body as { stage?: string }).stage === "pose",
  );
  expect(poseScore?.body).toMatchObject({ stage: "pose", subjectBase64: expect.any(String) });
  expect(poseSheet?.body).toMatchObject({
    subjectBase64: (poseScore?.body as { subjectBase64?: string })?.subjectBase64,
    candidates: [{ variantIndex: 0 }],
  });
});

it("runs confirmed A/B, maps Python face and hem scores, writes PNG and sends a blind gallery to chat", async () => {
  const harness = await fixture();
  const judge = createVlmJudge({
    baseURL: `${harness.evaluatorUrl}/v1`,
    apiKey: "mock-token",
    model: "vision-chat",
    fetch,
  });
  const { directory, run } = await harness.run({ live: true, withVlmJudge: true }, judge);
  expect(harness.appCalls.slice(0, 6)).toEqual([
    "/api/assets",
    "/api/assets",
    "/api/capabilities/preview.estimate",
    "/api/confirmations",
    "/api/capabilities/preview.generate",
    "/api/capabilities/preview.compareFaces",
  ]);
  expect(harness.evaluatorCalls.map(({ url }) => url)).toEqual([
    "/v1/score/candidates",
    "/v1/face/compare",
    "/v1/eval/contact-sheet",
    "/v1/eval/contact-sheet",
  ]);
  expect(harness.evaluatorCalls[1]?.body).toMatchObject({ headTopY: 0.05, returnCrops: true });
  expect(harness.evaluatorCalls[2]?.body).toMatchObject({
    candidates: [
      { headTopY: 0.05, footBottomY: 0.95 },
      { headTopY: 0.05, footBottomY: 0.95 },
    ],
  });
  expect(harness.evaluatorCalls[2]?.body).not.toHaveProperty("anchorTopY");
  expect(run.cases[0]).toMatchObject({
    status: "generated",
    sheet: "hem_delta_65_vs_76.png",
    warnings: expect.arrayContaining(["face_identity_drift"]),
    judge: { status: "scored", model: "vision-chat", verdict: judgeVerdict },
    faces: [{ faceCosineSimilarity: 0.54, landmarkDriftNorm: 0.08 }, { faceCosineSimilarity: 0.7 }],
    steps: [
      {
        hemDeltaComparison: { targetDeltaNorm: 0.06, observedDeltaNorm: null },
        candidates: [
          {
            specLabel: "M · 65cm",
            objectiveScore: { observedBottomY: 0.61, faceEngine: "arcface" },
          },
          {
            specLabel: "L · 76cm",
            objectiveScore: { observedBottomY: null, faceEngine: "fallback" },
          },
        ],
        diagnostics: [
          { code: "face_identity_drift", variantIndex: 0 },
          { code: "face_identity_drift", variantIndex: 1 },
        ],
      },
    ],
  });
  expect(imageDimensions(await readFile(join(directory, "hem_delta_65_vs_76.png")))).toMatchObject({
    mime: "image/png",
    width: 2496,
    height: 1297,
  });
  const payload = JSON.stringify(harness.chatCalls[0]);
  const data = /data:image\/png;base64,([A-Za-z0-9+/=]+)/u.exec(payload)?.[1];
  expect(imageDimensions(Buffer.from(data ?? "", "base64")).height).toBe(1218);
  expect(payload).toContain('"model":"vision-chat"');
  const report = await readFile(join(directory, "report.md"), "utf8");
  expect(report).toContain("盲审模型");
  expect(report).toContain("人脸分（批次） | 人脸分（专项）");
  expect(await readFile(join(directory, "summary.json"), "utf8")).not.toContain("cropBase64");

  const delta = compareRuns(run, structuredClone(run));
  expect(delta).toContain("| 综合分 | 75.00 | 75.00 | 0.00 | 1 |");
  expect(delta).toContain("| face_visually_consistent | 0.0% | 0.0% | 0.0% | 1 |");
  const changed = structuredClone(run);
  const grade = changed.cases[0]?.steps[0]?.candidates?.[0]?.objectiveScore;
  if (grade) grade.overall += 4;
  expect(compareRuns(run, changed)).toContain("| 综合分 | 75.00 | 77.00 | +2.00 | 1 |");
});

it("makes face comparison read-only, suppresses unrequested crops, and degrades if the sidecar is unavailable", async () => {
  const working = await fixture();
  const asset = await working.api.assets.put(png(800, 900), "image/png");
  const input = { subjectAssetId: asset.id, candidateAssetIds: [asset.id] };
  expect(working.api.registry.get("preview.compareFaces")?.risk).toBe("read");
  const scored = await working.api.call("preview.compareFaces", input);
  expect(scored).toMatchObject({
    available: true,
    candidates: [{ assetId: asset.id, faceCosineSimilarity: 0.54 }],
  });
  expect(scored).not.toHaveProperty("subjectCropBase64", expect.any(String));
  expect(
    await working.api.call("preview.compareFaces", { ...input, returnCrops: true }),
  ).toMatchObject({
    subjectCropBase64: expect.any(String),
    candidates: [{ cropBase64: expect.any(String) }],
  });

  const offline = await fixture({ evaluatorOffline: true });
  const stored = await offline.api.assets.put(png(800, 900), "image/png");
  expect(
    await offline.api.call("preview.compareFaces", {
      subjectAssetId: stored.id,
      candidateAssetIds: [stored.id],
    }),
  ).toEqual({ available: false, reason: "evaluator_unavailable" });
  const { run } = await offline.run({ live: true });
  expect(run.cases[0]).toMatchObject({
    status: "generated",
    warnings: expect.arrayContaining([
      "compare_faces:evaluator_unavailable",
      "contact_sheet:evaluator_unavailable",
    ]),
  });
});

it("requires the server's scoped evaluation key for non-browser confirmations", async () => {
  const harness = await fixture();
  const confirmation = (capabilityId: string, value?: string) =>
    fetch(`${harness.server}/api/confirmations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(value && { authorization: `Bearer ${value}` }),
      },
      body: JSON.stringify({ capabilityId }),
    });
  for (const result of await Promise.all([
    confirmation("preview.generate"),
    confirmation("preview.generate", "wrong"),
    confirmation("preview.recordPreference", key),
  ]))
    expect(result.status).toBe(403);
  const issued = await confirmation("preview.derivePose", key);
  expect(issued.status).toBe(201);
  expect(await issued.json()).toMatchObject({
    capabilityId: "preview.derivePose",
    token: expect.any(String),
  });
});

it("validates binary-only judge answers and degrades malformed chat responses", async () => {
  const wrap = (value: unknown) => ({ choices: [{ message: { content: JSON.stringify(value) } }] });
  expect(parseJudgeResponse(wrap(judgeVerdict))).toEqual(judgeVerdict);
  expect(parseJudgeResponse(wrap({ ...judgeVerdict, no_limb_artifacts: "Pass" }))).toBeUndefined();
  expect(parseJudgeResponse(wrap({ ...judgeVerdict, extra: true }))).toBeUndefined();
  expect(
    parseJudgeResponse(wrap({ ...judgeVerdict, rootCauseNote: "word ".repeat(41) })),
  ).toBeUndefined();
  const endpoint = await localServer(async (request, response) => {
    await readBody(request);
    sendJson(response, { choices: [{ message: { content: "No valid JSON" } }] });
  });
  const judge = createVlmJudge({ baseURL: endpoint, apiKey: "stub", model: "vision-chat", fetch });
  expect(await judge(png(16, 16), { pose: false, candidateLengths: [] })).toEqual({
    status: "unavailable",
    reason: "judge_invalid_json",
  });
});
