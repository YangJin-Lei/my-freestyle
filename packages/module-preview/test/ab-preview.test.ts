import {
  ImageCap,
  ImageGenerationError,
  type ImageGenerator,
  type ImageRequest,
  PreviewBatchResult,
  PreviewGenerateResult,
  type ScoreCandidatesInput,
} from "@freestyle/sdk";
import { expect, it } from "vitest";
import { buildPreviewCacheKey, computeBytesSha256 } from "../src/cache";
import { PoseEstimate, PoseResult } from "../src/pose";
import { previewFixture } from "./preview-fixture";

function imageGenerator(
  requests: ImageRequest[],
  fails: (index: number, request: ImageRequest) => boolean = () => false,
) {
  let started = 0;
  let active = 0;
  let peak = 0;
  const generator: ImageGenerator = {
    id: "openai",
    model: "gpt-image-2.6-sunburst",
    capabilities: new Set([ImageCap.ReferenceImages]),
    dataLeavesDevice: false,
    dataClasses: new Set(),
    async generate(request) {
      requests.push(request);
      const index = started++;
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      if (fails(index, request)) throw new ImageGenerationError("upstream_error", 503, true);
      return [{ mime: "image/png", base64: Buffer.from(`generated-${index}`).toString("base64") }];
    },
    submit: async () => {
      throw new Error("unexpected submit");
    },
    poll: async () => {
      throw new Error("unexpected poll");
    },
  };
  return { generator, peak: () => peak };
}

it("quotes and caches A/B independently, including an existing unindexed A cache entry", async () => {
  const requests: ImageRequest[] = [];
  const { generator, peak } = imageGenerator(requests);
  const { assets, call, db } = await previewFixture(undefined, { ImageGenerator: generator });
  const subject = await assets.put(Buffer.from("subject"), "image/png");
  const single = { scene: "apparel", subjectAssetId: subject.id };
  const dual = { ...single, candidateCount: 2 };
  const initial = await call("preview.estimate", single);
  const dualQuote = await call("preview.estimate", dual);
  expect(initial).toMatchObject({ estimatedCostUsd: { min: 0.03, max: 0.221 }, candidates: [] });
  expect(dualQuote).toMatchObject({ estimatedCostUsd: { min: 0.06, max: 0.442 }, candidates: [] });

  const first = PreviewGenerateResult.parse(await call("preview.generate", single));
  expect(first.status).toBe("succeeded");
  if (first.status !== "succeeded") return;
  const saved = db
    .prepare("SELECT spec_json FROM preview_cache WHERE cache_key = ?")
    .get(first.cacheKey) as { spec_json: string };
  const { variantIndex, version: _version, ...legacySpec } = JSON.parse(saved.spec_json);
  expect(variantIndex).toBe(0);
  const legacy = buildPreviewCacheKey(legacySpec);
  db.prepare("UPDATE preview_cache SET cache_key = ?, spec_json = ? WHERE cache_key = ?").run(
    legacy.cacheKey,
    legacy.specJson,
    first.cacheKey,
  );

  expect(await call("preview.estimate", dual)).toMatchObject({
    cacheHit: false,
    estimatedCostUsd: { min: 0.03, max: 0.221 },
    candidates: [{ label: "A", assetId: first.assetId, cached: true }],
  });
  const mixed = PreviewGenerateResult.parse(await call("preview.generate", dual));
  expect(mixed).toMatchObject({
    assetId: first.assetId,
    cached: true,
    candidates: [
      { label: "A", assetId: first.assetId, cached: true },
      { label: "B", cached: false },
    ],
  });
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(await call("preview.estimate", dual)).toMatchObject({
    cacheHit: true,
    estimatedCostUsd: { min: 0, max: 0 },
    candidates: [{ label: "A" }, { label: "B" }],
  });

  const refreshed = PreviewBatchResult.parse(
    await call("preview.generate", { ...dual, forceRefresh: true }),
  );
  expect(peak()).toBe(2);
  expect(new Set(refreshed.candidates.map(({ assetId }) => assetId)).size).toBe(2);
  const records = db.prepare("SELECT spec_json FROM preview_cache").all() as {
    spec_json: string;
  }[];
  expect(records.map(({ spec_json }) => JSON.parse(spec_json).variantIndex)).toEqual(
    expect.arrayContaining([0, 1]),
  );
});

it("passes the first deduplicated garment reference only for apparel scoring", async () => {
  const requests: ImageRequest[] = [];
  const scores: ScoreCandidatesInput[] = [];
  const { generator } = imageGenerator(requests);
  const { assets, call } = await previewFixture(undefined, {
    ImageGenerator: generator,
    FitEvaluatorPort: {
      scoreCandidates: async (input: ScoreCandidatesInput) => {
        scores.push(input);
      },
    },
  });
  const subject = await assets.put(Buffer.from("subject"), "image/png");
  const chart = await assets.put(Buffer.from("chart"), "image/png");
  const garment = await assets.put(Buffer.from("first-garment"), "image/jpeg");
  const secondary = await assets.put(Buffer.from("secondary"), "image/png");
  const input = {
    subjectAssetId: subject.id,
    referenceRoles: [
      { role: "size_chart", assetId: chart.id },
      { role: "garment", assetId: garment.id },
      { role: "garment", assetId: garment.id },
      { role: "garment", assetId: secondary.id },
    ],
  };
  await call("preview.generate", { scene: "apparel", ...input });
  await call("preview.generate", { scene: "outfit", ...input });
  expect(requests[0]?.references?.map(({ id }) => id)).toEqual([
    subject.id,
    chart.id,
    garment.id,
    secondary.id,
  ]);
  expect(scores[0]).toMatchObject({
    stage: "apparel",
    garment: { mime: "image/jpeg", imageBase64: Buffer.from("first-garment").toString("base64") },
  });
  expect(scores[1]?.garment).toBeUndefined();
});

it.each([
  {
    length: 68,
    oldLine:
      "REGULAR GARMENT COVERAGE (REQUIRED): Drape past the waistband and cover any drawstrings above the calibrated hem. Let the garment reach its target on the hip; never tuck, bunch, or shorten it back to the waist. ",
    currentOpening: "REGULAR GARMENT COVERAGE",
  },
  {
    length: 108,
    oldLine:
      "LONG COAT / TRENCH COVERAGE (REQUIRED): Vertically extend the coat body continuously below the hips strictly following the calibrated bottomY target into the mid-thigh or knee / lower-calf zone as calibrated. Strictly FORBIDDEN to truncate or shrink this coat hem up to the upper thigh root or hip line. ",
    currentOpening: "LONG COAT / TRENCH COVERAGE",
  },
])(
  "invalidates the old v2 prompt cache for $length cm",
  async ({ length, oldLine, currentOpening }) => {
    const requests: ImageRequest[] = [];
    const { generator } = imageGenerator(requests);
    const { assets, call, db } = await previewFixture(undefined, { ImageGenerator: generator });
    const subject = await assets.put(Buffer.from("subject"), "image/png");
    const input = {
      scene: "apparel",
      subjectAssetId: subject.id,
      effectiveHeightCm: 175,
      garment: { garmentLengthCm: length },
    };
    const current = PreviewGenerateResult.parse(await call("preview.generate", input));
    if (current.status !== "succeeded") throw new Error("expected successful preview");
    const saved = db
      .prepare("SELECT spec_json FROM preview_cache WHERE cache_key = ?")
      .get(current.cacheKey) as { spec_json: string };
    const { version, ...spec } = JSON.parse(saved.spec_json);
    expect(version).toBe(2);
    const prompt = current.prompt ?? "";
    expect(prompt).toContain(currentOpening);
    const oldPrompt = prompt
      .split("\n")
      .map((line) =>
        line.startsWith(currentOpening)
          ? oldLine + line.slice(line.indexOf("Apply this coverage"))
          : line,
      )
      .join("\n");
    const old = buildPreviewCacheKey({
      ...spec,
      promptSha256: computeBytesSha256(Buffer.from(oldPrompt)),
    });
    expect(old.cacheKey).not.toBe(current.cacheKey);
    db.prepare("UPDATE preview_cache SET cache_key = ?, spec_json = ? WHERE cache_key = ?").run(
      old.cacheKey,
      old.specJson,
      current.cacheKey,
    );

    expect(await call("preview.estimate", input)).toMatchObject({ cacheHit: false });
    expect(await call("preview.generate", input)).toMatchObject({
      cacheKey: current.cacheKey,
      cached: false,
    });
    expect(await call("preview.estimate", input)).toMatchObject({ cacheHit: true });
    expect(requests).toHaveLength(2);
  },
);

it("recomputes the B garment proportions from calibration and from a precomputed Studio overlay", async () => {
  const requests: ImageRequest[] = [];
  const { generator } = imageGenerator(requests);
  const { assets, call } = await previewFixture(undefined, { ImageGenerator: generator });
  const subject = await assets.put(Buffer.from("subject"), "image/png");
  const garment = {
    selectedSize: "M",
    garmentLengthCm: 65,
    garmentShoulderCm: 43,
    garmentChestCm: 106,
  };
  const base = {
    scene: "apparel",
    subjectAssetId: subject.id,
    candidateCount: 2,
    abMode: "compare_spec",
    compareGarment: {
      selectedSize: "L",
      garmentLengthCm: 76,
      garmentShoulderCm: 50,
      garmentChestCm: 118,
    },
  };
  const result = PreviewBatchResult.parse(
    await call("preview.generate", {
      ...base,
      calibration: {
        photo: { imageWidth: 1000, imageHeight: 1500 },
        anchors: { headTopY: 0.05, footBottomY: 0.97, shoulderY: 0.23 },
        body: { heightCm: 170 },
        garment,
      },
    }),
  );
  const [a, b] = result.candidates;
  expect(a).toMatchObject({ specLabel: "M · 65cm", proportion: { garmentLengthCm: 65 } });
  expect(b).toMatchObject({ specLabel: "L · 76cm", proportion: { garmentLengthCm: 76 } });
  expect(b?.proportion?.anchor.bottomY).toBeGreaterThan(a?.proportion?.anchor.bottomY ?? 1);
  expect(b?.proportion?.shoulderWidthRatio).toBeGreaterThan(a?.proportion?.shoulderWidthRatio ?? 1);
  const byAssetId = new Map(
    result.candidates.map(({ variantIndex, assetId }) => [variantIndex, assetId]),
  );
  const aImage = a && (await assets.get(byAssetId.get(0) ?? ""));
  const bImage = b && (await assets.get(byAssetId.get(1) ?? ""));
  const promptFor = (bytes: Uint8Array | undefined) => {
    const index = Number(
      Buffer.from(bytes ?? [])
        .toString()
        .replace("generated-", ""),
    );
    return requests[index]?.prompt;
  };
  expect(promptFor(aImage?.bytes)).toContain("length 65 cm");
  expect(promptFor(bImage?.bytes)).toContain("length 76 cm");

  const fromOverlay = PreviewBatchResult.parse(
    await call("preview.generate", {
      ...base,
      garment,
      proportion: a?.proportion,
    }),
  );
  expect(fromOverlay.candidates[1]?.proportion?.anchor.bottomY).toBeCloseTo(
    b?.proportion?.anchor.bottomY ?? 0,
    5,
  );
  expect(fromOverlay.candidates[1]?.proportion?.shoulderWidthRatio).toBeCloseTo(
    b?.proportion?.shoulderWidthRatio ?? 0,
    5,
  );

  const incomplete = {
    ...base,
    garment: { selectedSize: "M" },
    proportion: { ...a?.proportion, garmentLengthCm: undefined },
  };
  expect(await call("preview.estimate", incomplete)).toMatchObject({
    estimatedCostUsd: { min: 0.03, max: 0.221 },
    warnings: [expect.stringContaining("preview_compare_calibration_missing")],
  });
  expect(await call("preview.generate", incomplete)).toMatchObject({
    status: "succeeded",
    candidates: [{ label: "A" }],
    warnings: [expect.stringContaining("preview_compare_calibration_missing")],
  });
});

it("keeps successful B when A fails and applies the same batch rules to pose", async () => {
  const { generator, peak } = imageGenerator(
    [],
    (index, request) => request.prompt.includes("requested size: M") || index === 2,
  );
  const { assets, call } = await previewFixture(undefined, { ImageGenerator: generator });
  const source = await assets.put(Buffer.from("source"), "image/png");
  const result = PreviewGenerateResult.parse(
    await call("preview.generate", {
      scene: "apparel",
      subjectAssetId: source.id,
      candidateCount: 2,
      abMode: "compare_spec",
      garment: { selectedSize: "M" },
      compareGarment: { selectedSize: "L" },
    }),
  );
  expect(result).toMatchObject({
    status: "succeeded",
    warnings: [expect.stringContaining("候选 A")],
    candidates: [{ label: "B", variantIndex: 1 }],
  });
  expect(result).not.toHaveProperty("assetId", expect.any(String));
  const pose = { anchorResultAssetId: source.id, posePreset: "slight_lean", candidateCount: 2 };
  const estimate = PoseEstimate.parse(await call("preview.estimatePose", pose));
  expect(estimate.estimatedCostUsd).toEqual({ min: 0.06, max: 0.442 });
  const derived = PoseResult.parse(await call("preview.derivePose", pose));
  expect(derived.status).toBe("succeeded");
  if (derived.status !== "succeeded") throw new Error("expected a surviving pose");
  expect(derived.candidates).toHaveLength(1);
  const [survivingPose] = derived.candidates;
  expect(derived.warnings).toEqual([
    expect.stringContaining(survivingPose?.label === "A" ? "候选 B" : "候选 A"),
  ]);
  expect(peak()).toBe(2);
  expect(await call("preview.estimatePose", pose)).toMatchObject({
    cacheHit: false,
    estimatedCostUsd: { min: 0.03, max: 0.221 },
    candidates: [{ label: survivingPose?.label }],
  });
});

it("returns a generation error when both candidates fail", async () => {
  const { generator } = imageGenerator([], () => true);
  const { assets, call } = await previewFixture(undefined, { ImageGenerator: generator });
  const source = await assets.put(Buffer.from("source"), "image/png");
  expect(
    await call("preview.generate", { scene: "hair", subjectAssetId: source.id, candidateCount: 2 }),
  ).toMatchObject({
    status: "failed",
    batchId: expect.any(String),
    candidates: [],
    error: { code: "upstream_error" },
    warnings: [expect.stringContaining("候选 A"), expect.stringContaining("候选 B")],
  });
});
