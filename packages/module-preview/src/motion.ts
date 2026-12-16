import {
  type AssetStore,
  defineCapability,
  type JobStore,
  type ModuleRegistrar,
  MotionAssetMime,
  MotionDuration,
  MotionJobStatus,
  MotionPreviewInput,
  type StoredAsset,
  type VideoFrame,
  VideoGenerationError,
  type VideoGenerationRequest,
  type VideoGenPort,
  z,
} from "@freestyle/sdk";
import {
  buildPreviewCacheKey,
  computeBytesSha256,
  lookupValidCache,
  peekCacheHit,
  saveCacheEntry,
} from "./cache";
import { CostRangeSchema } from "./execution";
import { buildMotionPrompt } from "./motion-prompts";

const JOB_KIND = "preview.createMotion";
const UNAVAILABLE =
  "动图服务未启用。请在 config.toml 的 [video] 启用 stub，或填写外部网关地址、模型与费用区间。";
const ErrorDetail = z.object({ code: z.string(), retryable: z.boolean() });
const Clip = z.object({
  assetId: z.string(),
  assetUrl: z.string(),
  url: z.string(),
  mime: MotionAssetMime,
});
const Progress = z.number().int().min(0).max(100);
const JobUpdate = z.object({
  progress: Progress,
  clip: Clip.optional(),
  error: ErrorDetail.optional(),
});
const JobOutput = Clip.partial().extend({
  jobId: z.string(),
  status: MotionJobStatus,
  progress: Progress,
  error: ErrorDetail.optional(),
  message: z.string().optional(),
});
const CreateOutput = z.discriminatedUnion("status", [
  z.object({ jobId: z.string(), status: z.literal("queued"), cached: z.literal(false) }),
  Clip.extend({ status: z.literal("succeeded"), cached: z.literal(true) }),
  z.object({ status: z.literal("failed"), message: z.string(), error: ErrorDetail }),
  z.object({
    status: z.literal("unavailable"),
    available: z.literal(false),
    reason: z.string(),
    message: z.string(),
  }),
]);
const EstimateOutput = z.object({
  available: z.boolean(),
  configured: z.boolean(),
  provider: z.string().optional(),
  model: z.string().optional(),
  modeSupported: z.boolean().optional(),
  durationSec: MotionDuration,
  estimatedWaitSec: z.number().nonnegative().optional(),
  estimatedCostUsd: CostRangeSchema.optional(),
  cacheHit: z.boolean(),
  cacheKey: z.string().optional(),
  cachedAssetId: z.string().optional(),
  reason: z.string().optional(),
  message: z.string().optional(),
  error: ErrorDetail.optional(),
});

type MotionInput = z.output<typeof MotionPreviewInput>;

class MotionInputError extends Error {}

function errorDetail(error: unknown): z.infer<typeof ErrorDetail> {
  if (error instanceof VideoGenerationError)
    return { code: error.code, retryable: error.retryable };
  if (error instanceof MotionInputError) return { code: error.message, retryable: false };
  return { code: "motion_generation_failed", retryable: false };
}

async function loadFrame(
  assets: AssetStore,
  id: string,
  role: "start" | "end",
): Promise<VideoFrame> {
  const asset: StoredAsset | undefined = await assets.get(id);
  if (!asset) throw new MotionInputError(`motion_${role}_asset_not_found`);
  if (
    !["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"].includes(asset.info.mime)
  ) {
    throw new MotionInputError(`motion_${role}_asset_not_image`);
  }
  return { bytes: asset.bytes, mime: asset.info.mime };
}

async function prepareMotion(assets: AssetStore, generator: VideoGenPort, input: MotionInput) {
  if (!generator.supportedModes.includes(input.mode))
    throw new MotionInputError("motion_mode_unsupported");
  if (input.mode === "first_last_frame_turn" && !input.endAssetId)
    throw new MotionInputError("motion_end_asset_required");
  if (input.mode === "single_image_motion" && input.endAssetId)
    throw new MotionInputError("motion_end_asset_unexpected");
  const startImage = await loadFrame(assets, input.startAssetId, "start");
  const prompt = buildMotionPrompt(input);
  const options = {
    preset: input.motionPreset,
    durationSec: input.durationSec,
    prompt,
    startImage,
  };
  const request: VideoGenerationRequest = input.endAssetId
    ? {
        ...options,
        mode: "first_last_frame_turn",
        endImage: await loadFrame(assets, input.endAssetId, "end"),
      }
    : { ...options, mode: "single_image_motion" };
  const start = {
    role: "motion_start" as const,
    mime: startImage.mime,
    contentSha256: computeBytesSha256(startImage.bytes),
  };
  const end = request.endImage && {
    role: "motion_end" as const,
    mime: request.endImage.mime,
    contentSha256: computeBytesSha256(request.endImage.bytes),
  };
  const fingerprint = buildPreviewCacheKey({
    kind: "motion_i2v",
    providerId: generator.id,
    model: generator.model,
    providerConfiguration: generator.cacheConfiguration,
    promptSha256: computeBytesSha256(Buffer.from(prompt, "utf8")),
    references: end ? [start, end] : [start],
    mode: request.mode,
    motionPreset: request.preset,
    durationSec: request.durationSec,
  });
  return { ...fingerprint, request };
}

function clipOf(id: string, url: string, mime: string): z.infer<typeof Clip> {
  return { assetId: id, assetUrl: url, url, mime: MotionAssetMime.parse(mime) };
}

function createMotionQueue(
  registrar: ModuleRegistrar,
  assets: AssetStore,
  jobs: JobStore,
  generator: VideoGenPort,
) {
  const { repository } = registrar;
  type Prepared = Awaited<ReturnType<typeof prepareMotion>>;
  type Admission = Extract<z.infer<typeof CreateOutput>, { status: "queued" | "succeeded" }>;
  const pending = new Map<string, Promise<Admission>>();

  async function run(jobId: string, { request, cacheKey, specJson }: Prepared, nowIso: string) {
    let progress = 0;
    try {
      await jobs.update(jobId, { status: "running", attempts: 1, result: { progress } });
      const result = await generator.generate(request, async (percent) => {
        if (!Number.isFinite(percent)) return;
        const next = Math.min(99, Math.floor(percent));
        if (next <= progress) return;
        progress = next;
        await jobs.update(jobId, { result: { progress } });
      });
      const mime = MotionAssetMime.parse(result.mime);
      const asset = await assets.put(result.bytes, mime);
      const clip = clipOf(asset.id, asset.url, asset.mime);
      await saveCacheEntry(repository, {
        cache_key: cacheKey,
        spec_json: specJson,
        provider: generator.id,
        model: generator.model,
        asset_id: clip.assetId,
        url: clip.url,
        mime: clip.mime,
        prompt: "",
        created_at: nowIso,
        last_hit_at: nowIso,
      });
      await jobs.update(jobId, { status: "succeeded", result: { progress: 100, clip } });
    } catch (error) {
      await jobs
        .update(jobId, { status: "failed", result: { progress, error: errorDetail(error) } })
        .catch(() => undefined);
    } finally {
      pending.delete(cacheKey);
    }
  }

  return async function enqueue(
    prepared: Prepared,
    refresh: boolean | undefined,
    nowIso: string,
  ): Promise<Admission> {
    const { cacheKey } = prepared;
    for (;;) {
      const existing = pending.get(cacheKey);
      if (existing) {
        const result = await existing;
        if (!refresh || !result.cached) return result;
        continue;
      }
      const operation = (async (): Promise<Admission> => {
        const cached = !refresh && (await lookupValidCache(repository, assets, cacheKey, nowIso));
        if (cached) {
          pending.delete(cacheKey);
          return {
            status: "succeeded",
            cached: true,
            ...clipOf(cached.asset_id, cached.url, cached.mime),
          };
        }
        const job = await jobs.create(JOB_KIND, {
          cacheKey,
          provider: generator.id,
          mode: prepared.request.mode,
        });
        setImmediate(() => void run(job.id, prepared, nowIso));
        return { jobId: job.id, status: "queued", cached: false };
      })().catch((error) => {
        pending.delete(cacheKey);
        throw error;
      });
      pending.set(cacheKey, operation);
      return operation;
    }
  };
}

export function registerMotionCapabilities(
  registrar: ModuleRegistrar,
  { assets, jobs, generator }: { assets: AssetStore; jobs?: JobStore; generator?: VideoGenPort },
): void {
  const queue = jobs && generator && createMotionQueue(registrar, assets, jobs, generator);
  const unavailable = { available: false as const, reason: UNAVAILABLE, message: UNAVAILABLE };

  registrar.capability(
    defineCapability({
      id: "preview.estimateMotion",
      risk: "read",
      input: MotionPreviewInput,
      output: EstimateOutput,
      handler: async (input): Promise<z.infer<typeof EstimateOutput>> => {
        const base = {
          configured: Boolean(queue),
          durationSec: input.durationSec,
          cacheHit: false,
        };
        if (!queue || !generator) return { ...base, ...unavailable };
        const modeSupported = generator.supportedModes.includes(input.mode);
        const provider = { provider: generator.id, model: generator.model, modeSupported };
        try {
          const { cacheKey } = await prepareMotion(assets, generator, input);
          const cached = input.forceRefresh
            ? { hit: false }
            : await peekCacheHit(registrar.repository, assets, cacheKey);
          const quote = generator.estimate(input.durationSec);
          return {
            ...base,
            ...provider,
            available: true,
            estimatedCostUsd: cached.hit
              ? { min: 0, max: 0 }
              : { min: quote.minUsd, max: quote.maxUsd },
            estimatedWaitSec: cached.hit ? 0 : quote.estimatedWaitSec,
            cacheHit: cached.hit,
            cacheKey,
            cachedAssetId: cached.assetId,
          };
        } catch (error) {
          const detail = errorDetail(error);
          return {
            ...base,
            ...provider,
            available: false,
            reason: detail.code,
            message: detail.code,
            error: detail,
          };
        }
      },
    }),
  );

  registrar.capability(
    defineCapability({
      id: JOB_KIND,
      risk: "side_effect",
      input: MotionPreviewInput,
      output: CreateOutput,
      handler: async (input, ctx): Promise<z.infer<typeof CreateOutput>> => {
        if (!queue || !generator) return { status: "unavailable", ...unavailable };
        try {
          return await queue(
            await prepareMotion(assets, generator, input),
            input.forceRefresh,
            ctx.now().toISOString(),
          );
        } catch (error) {
          const detail = errorDetail(error);
          return { status: "failed", message: detail.code, error: detail };
        }
      },
    }),
  );

  registrar.capability(
    defineCapability({
      id: "preview.getMotionJob",
      risk: "read",
      input: z.object({ jobId: z.string().min(1).max(128) }),
      output: JobOutput,
      handler: async ({ jobId }): Promise<z.infer<typeof JobOutput>> => {
        const job = await jobs?.get(jobId).catch(() => null);
        if (job === null) {
          return {
            jobId,
            status: "failed",
            progress: 0,
            message: "motion_job_unavailable",
            error: { code: "motion_job_unavailable", retryable: true },
          };
        }
        if (!job || job.kind !== JOB_KIND) {
          return {
            jobId,
            status: "failed",
            progress: 0,
            message: "motion_job_not_found",
            error: { code: "motion_job_not_found", retryable: false },
          };
        }
        const update = JobUpdate.safeParse(job.result);
        const detail =
          update.data?.error ??
          (job.status === "failed"
            ? { code: "motion_job_interrupted", retryable: true }
            : undefined);
        return {
          jobId,
          status: job.status === "pending" ? "queued" : job.status,
          progress: update.data?.progress ?? 0,
          ...update.data?.clip,
          error: detail,
          message: detail?.code,
        };
      },
    }),
  );
}
