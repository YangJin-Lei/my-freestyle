import { expect, it, vi } from "vitest";
import { createVideoGenAdapter } from "../apps/server/src/adapters/video-gen";
import { createHttpApp } from "../packages/interface-http/src/index";
import { previewFixture } from "../packages/module-preview/test/preview-fixture";
import {
  createAuditingFetch,
  createConfirmationIssuer,
  VideoConfig,
} from "../packages/platform/src/index";

const origin = "http://127.0.0.1:3456";
const host = new URL(origin).host;
const createId = "preview.createMotion";
const estimateId = "preview.estimateMotion";

function http(fixture: Awaited<ReturnType<typeof previewFixture>>) {
  const app = createHttpApp({
    ...fixture,
    modules: [],
    packs: [],
    confirmations: createConfirmationIssuer(),
  });
  const post = (path: string, body: unknown) =>
    app.request(`${origin}${path}`, {
      method: "POST",
      headers: {
        Host: host,
        Origin: origin,
        "Sec-Fetch-Site": "same-origin",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const call = (id: string, body: unknown) => post(`/api/capabilities/${id}`, body);
  async function issue(capabilityId: string) {
    const response = await post("/api/confirmations", { capabilityId });
    expect(response.status).toBe(201);
    return (await response.json()).token as string;
  }
  return {
    app,
    call,
    issue,
    async poll(jobId: string) {
      const response = await call("preview.getMotionJob", { jobId });
      expect(response.status).toBe(200);
      return response.json();
    },
  };
}

it("confirms once, queues a stub without waiting, polls progress, serves an animated WebP and then hits cache", async () => {
  const outbound = vi.fn<typeof fetch>();
  const generator = createVideoGenAdapter(VideoConfig.parse({ provider: "stub" }), {
    fetch: outbound,
  });
  const fixture = await previewFixture({}, { VideoGenPort: generator });
  const { app, call, issue, poll } = http(fixture);
  const front = await fixture.assets.put(Buffer.from("front"), "image/jpeg");
  const side = await fixture.assets.put(Buffer.from("side"), "image/png");
  const input = {
    startAssetId: front.id,
    endAssetId: side.id,
    mode: "first_last_frame_turn",
    motionPreset: "slow_turn",
    durationSec: 5,
  };

  expect((await call("preview.listScenePresets", {})).status).toBe(200);
  const quote = await (await call(estimateId, input)).json();
  expect(quote).toMatchObject({
    available: true,
    provider: "stub",
    estimatedCostUsd: { min: 0, max: 0 },
    estimatedWaitSec: 1,
    durationSec: 5,
    cacheHit: false,
  });
  expect(
    (await (await call(estimateId, { ...input, endAssetId: undefined })).json()).error.code,
  ).toBe("motion_end_asset_required");
  expect((await call(createId, input)).status).toBe(403);
  const token = await issue(createId);
  const created = await call(createId, { ...input, confirmToken: token });
  expect(created.status).toBe(200);
  const job = await created.json();
  expect(job).toMatchObject({ jobId: expect.any(String), status: "queued", cached: false });
  expect((await call(createId, { ...input, confirmToken: token })).status).toBe(403);
  await vi.waitFor(async () => {
    expect(await poll(job.jobId)).toMatchObject({
      status: "running",
      progress: expect.any(Number),
    });
  });
  const finished = await vi.waitFor(async () => {
    const result = await poll(job.jobId);
    expect(result).toMatchObject({
      status: "succeeded",
      progress: 100,
      mime: "image/webp",
      assetId: expect.any(String),
    });
    return result;
  });
  const asset = await app.request(`${origin}${finished.assetUrl}`, { headers: { Host: host } });
  expect(asset.status).toBe(200);
  expect(asset.headers.get("Content-Type")).toBe("image/webp");
  const bytes = Buffer.from(await asset.arrayBuffer());
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.toString("ascii", 8, 12)).toBe("WEBP");
  const firstFrame = bytes.indexOf("ANMF");
  expect(firstFrame).toBeGreaterThan(0);
  expect(bytes.indexOf("ANMF", firstFrame + 4)).toBeGreaterThan(firstFrame);
  expect(await (await call(estimateId, input)).json()).toMatchObject({
    cacheHit: true,
    cacheKey: quote.cacheKey,
    cachedAssetId: finished.assetId,
    estimatedWaitSec: 0,
  });
  expect(
    await (await call(createId, { ...input, confirmToken: await issue(createId) })).json(),
  ).toMatchObject({
    status: "succeeded",
    cached: true,
    assetId: finished.assetId,
    url: finished.assetUrl,
  });
  const refreshed = await (
    await call(createId, { ...input, forceRefresh: true, confirmToken: await issue(createId) })
  ).json();
  expect(refreshed).toMatchObject({ status: "queued", cached: false });
  expect(refreshed.jobId).not.toBe(job.jobId);
  await vi.waitFor(async () => {
    expect(await poll(refreshed.jobId)).toMatchObject({ status: "succeeded" });
  });
  expect(outbound).not.toHaveBeenCalled();
});

it("uses an audited HTTP gateway, persists only hashes, and serves bounded video byte ranges", async () => {
  const transport = vi.fn<typeof fetch>();
  const ftyp = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
  transport
    .mockResolvedValueOnce(Response.json({ jobId: "opaque_01" }))
    .mockResolvedValueOnce(Response.json({ status: "running", progress: 48 }))
    .mockResolvedValueOnce(
      Response.json({ status: "succeeded", mime: "video/mp4", base64: ftyp.toString("base64") }),
    );
  let audited: typeof fetch = transport;
  const fixture = await previewFixture(
    {},
    {
      VideoGenPort: createVideoGenAdapter(
        VideoConfig.parse({
          provider: "generic_http",
          model: "configured-model",
          baseUrl: "https://i2v.example.test/v1",
          supportedModes: ["single_image_motion"],
          minUsdPerSecond: 0.1,
          maxUsdPerSecond: 0.2,
        }),
        {
          fetch: (input, init) => audited(input, init),
          env: { FREESTYLE_VIDEO_API_KEY: "gateway-secret" },
          pollIntervalMs: 1,
        },
      ),
    },
  );
  audited = createAuditingFetch(fixture.db, {
    adapter: "video-i2v",
    baseFetch: transport,
    dataClasses: ["photos"],
  });
  const { app, call, issue, poll } = http(fixture);
  const frame = await fixture.assets.put(Buffer.from("frame-content"), "image/png");
  const input = {
    startAssetId: frame.id,
    mode: "single_image_motion",
    motionPreset: "fabric_showcase",
    durationSec: 5,
    customMotionNote: "personal note",
  };
  const quote = await (await call(estimateId, input)).json();
  expect(quote).toMatchObject({ available: true, estimatedCostUsd: { min: 0.5, max: 1 } });
  const job = await (
    await call(createId, { ...input, confirmToken: await issue(createId) })
  ).json();
  const finished = await vi.waitFor(async () => {
    const result = await poll(job.jobId);
    expect(result).toMatchObject({ status: "succeeded", mime: "video/mp4" });
    return result;
  });
  const uploaded = transport.mock.calls[0];
  expect(uploaded?.[0]).toBe("https://i2v.example.test/v1/jobs");
  expect(uploaded?.[1]).toMatchObject({
    redirect: "error",
    headers: { Authorization: "Bearer gateway-secret" },
  });
  expect(JSON.parse(String(uploaded?.[1]?.body))).toMatchObject({
    startImage: `data:image/png;base64,${Buffer.from("frame-content").toString("base64")}`,
    durationSec: 5,
    prompt: expect.stringContaining("personal note"),
  });
  expect(transport.mock.calls[1]?.[0]).toBe("https://i2v.example.test/v1/jobs/opaque_01");
  const requestAsset = (range?: string) =>
    app.request(`${origin}${finished.assetUrl}`, {
      headers: { Host: host, ...(range ? { Range: range } : {}) },
    });
  expect((await requestAsset()).status).toBe(200);
  const head = await requestAsset("bytes=4-7");
  expect(head.status).toBe(206);
  expect(head.headers.get("Content-Range")).toBe(`bytes 4-7/${ftyp.length}`);
  expect(await head.text()).toBe("ftyp");
  expect((await requestAsset("bytes=900-")).status).toBe(416);
  const json = JSON.stringify([
    ...fixture.db.prepare("SELECT detail FROM audit_log").all(),
    ...fixture.db.prepare("SELECT spec_json, prompt FROM preview_cache").all(),
    await fixture.jobs.get(job.jobId),
  ]);
  expect(json).toContain("motion_i2v");
  expect(json).toContain("promptSha256");
  expect(json).not.toMatch(/gateway-secret|personal note|ZnJhbWUtY29udGVudA==/u);
});
