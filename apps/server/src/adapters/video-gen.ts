import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  MotionAssetMime,
  type VideoFrame,
  VideoGenerationError,
  type VideoGenerationRequest,
  type VideoGenerationResult,
  type VideoGenPort,
  z,
} from "@freestyle/core";
import type { VideoConfig } from "@freestyle/platform";

const MAX_CLIP_BYTES = 25 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_CLIP_BYTES / 3) * 4;
const MAX_POLL_BYTES = MAX_BASE64_LENGTH + 4096;
const STUB_STEP_MS = 120;
// A 2 × 2, two-frame looping WebP, with 500 ms per frame.
const STUB_WEBP =
  "UklGRogAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKgAAAAAAAAAAAAEAAAEAAPQBAAJWUDhMEQAAAC8BQAAAB1DQgha0/4GI6H8AAEFOTUYqAAAAAAAAAAAAAQAAAQAA9AEAAFZQOEwRAAAALwFAAAAHUN/61rf/gYjofwAA";

const GatewayJob = z.object({ jobId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u) });
const GatewayState = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["queued", "running"]), progress: z.number().optional() }),
  z.object({ status: z.literal("failed") }),
  z.object({
    status: z.literal("succeeded"),
    mime: MotionAssetMime,
    base64: z.string().min(4).max(MAX_BASE64_LENGTH),
  }),
]);

function invalidResponse() {
  return new VideoGenerationError("motion_provider_invalid_response", false);
}

async function readJson(response: Response, limit: number): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    throw new VideoGenerationError(
      retryable ? "motion_provider_unavailable" : "motion_provider_rejected",
      retryable,
    );
  }
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw invalidResponse();
  }
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw invalidResponse();
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as unknown;
  } catch {
    throw invalidResponse();
  }
}

function asDataUri(frame: VideoFrame) {
  return `data:${frame.mime};base64,${Buffer.from(frame.bytes).toString("base64")}`;
}

function decodeClip(base64: string, mime: MotionAssetMime): VideoGenerationResult {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.byteLength > MAX_CLIP_BYTES || bytes.toString("base64") !== base64)
    throw invalidResponse();
  const validHeader =
    mime === "image/webp"
      ? bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
      : mime === "video/mp4"
        ? bytes.toString("ascii", 4, 8) === "ftyp"
        : bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (!validHeader) throw invalidResponse();
  return { bytes, mime };
}

function gatewayUrl(baseUrl: string | undefined) {
  if (!baseUrl) return undefined;
  try {
    const url = new URL(baseUrl);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }
    return url.href.replace(/\/+$/u, "");
  } catch {
    return undefined;
  }
}

interface AdapterDependencies {
  readonly fetch: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly pollIntervalMs?: number;
}

export function createVideoGenAdapter(
  config: VideoConfig,
  deps: AdapterDependencies,
): VideoGenPort | undefined {
  if (config.provider === "disabled") return undefined;
  if (config.provider === "stub") {
    return {
      id: "stub",
      model: "animated-webp-v1",
      cacheConfiguration: "stub-v1",
      supportedModes: ["single_image_motion", "first_last_frame_turn"],
      estimate: () => ({ minUsd: 0, maxUsd: 0, estimatedWaitSec: 1 }),
      async generate(_request, reportProgress) {
        for (const percent of [25, 60, 90]) {
          await delay(STUB_STEP_MS);
          await reportProgress(percent);
        }
        return { mime: "image/webp", bytes: Buffer.from(STUB_WEBP, "base64") };
      },
    };
  }

  const base = gatewayUrl(config.baseUrl);
  const model = config.model?.trim();
  const { minUsdPerSecond, maxUsdPerSecond } = config;
  if (!base || !model || minUsdPerSecond === undefined || maxUsdPerSecond === undefined)
    return undefined;
  const key = deps.env?.FREESTYLE_VIDEO_API_KEY?.trim() || config.apiKey?.trim();
  const headers = {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
  };
  const estimatedWaitSec = config.estimatedWaitSec ?? 90;

  async function generate(
    request: VideoGenerationRequest,
    reportProgress: (percent: number) => Promise<void>,
  ) {
    const signal = AbortSignal.timeout(300_000);
    try {
      const submitted = await deps.fetch(`${base}/jobs`, {
        method: "POST",
        headers,
        signal,
        redirect: "error",
        body: JSON.stringify({
          model,
          mode: request.mode,
          preset: request.preset,
          durationSec: request.durationSec,
          prompt: request.prompt,
          startImage: asDataUri(request.startImage),
          ...(request.endImage ? { endImage: asDataUri(request.endImage) } : {}),
        }),
      });
      const job = GatewayJob.safeParse(await readJson(submitted, 64 * 1024));
      if (!job.success) throw invalidResponse();
      const url = `${base}/jobs/${job.data.jobId}`;
      for (;;) {
        await delay(deps.pollIntervalMs ?? 1000, undefined, { signal });
        const response = await deps.fetch(url, { headers, signal, redirect: "error" });
        const state = GatewayState.safeParse(await readJson(response, MAX_POLL_BYTES));
        if (!state.success) throw invalidResponse();
        if (state.data.status === "failed")
          throw new VideoGenerationError("motion_provider_failed", false);
        if (state.data.status === "succeeded")
          return decodeClip(state.data.base64, state.data.mime);
        if (state.data.progress !== undefined) await reportProgress(state.data.progress);
      }
    } catch (error) {
      if (error instanceof VideoGenerationError) throw error;
      if (signal.aborted) throw new VideoGenerationError("motion_provider_timeout", true);
      throw new VideoGenerationError("motion_provider_unavailable", true);
    }
  }

  return {
    id: config.provider,
    model,
    cacheConfiguration: createHash("sha256").update(`video-gateway-v1\n${base}`).digest("hex"),
    supportedModes: config.supportedModes ?? ["single_image_motion"],
    estimate: (durationSec) => ({
      minUsd: minUsdPerSecond * durationSec,
      maxUsd: maxUsdPerSecond * durationSec,
      estimatedWaitSec,
    }),
    generate,
  };
}
