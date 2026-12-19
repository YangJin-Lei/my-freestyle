import {
  type ImageExecutionOptions,
  ImageGenerationError,
  type ImageGenerator,
  type ImageParams,
  type PreviewFailure,
  z,
} from "@freestyle/sdk";
import { type Resolution, resolveResolution } from "./pricing";

export const CostRangeSchema = z.object({
  min: z.number().min(0),
  max: z.number().min(0),
});

export const CostBreakdownSchema = z.object({
  referenceImageCount: z.number().int().min(0),
  outputUsd: CostRangeSchema,
  inputImagesUsd: CostRangeSchema,
});

export const UNCONFIGURED_MESSAGE =
  "未配置生图服务：在「设置」中填写生图 API Key，或配置 config.toml / 环境变量。";

class ReferenceLimitError extends ImageGenerationError {
  constructor(
    readonly maxReferences: number,
    readonly actualReferences: number,
  ) {
    super(
      "reference_limit_exceeded",
      undefined,
      false,
      `该生图模型最多支持 ${maxReferences} 张参考图，本次去重后共有 ${actualReferences} 张。`,
    );
  }
}

export function failureDetails(error: ImageGenerationError): z.infer<typeof PreviewFailure> {
  return {
    code: error.code,
    status: error.status,
    retryable: error.retryable,
    ...(error instanceof ReferenceLimitError
      ? {
          maxReferences: error.maxReferences,
          actualReferences: error.actualReferences,
        }
      : {}),
  };
}

export function checkReferenceLimit(generator: ImageGenerator, count: number): void {
  if (generator.maxReferences !== undefined && count > generator.maxReferences) {
    throw new ReferenceLimitError(generator.maxReferences, count);
  }
}

export function resolveImageExecution(
  generator: ImageGenerator,
  source?: Resolution,
  quality?: string,
  complexity?: string,
  defaultComplexity?: string,
) {
  const extra =
    quality || complexity
      ? { ...(quality && { quality }), ...(complexity && { complexity }) }
      : undefined;
  const params: ImageParams | undefined =
    source || extra || defaultComplexity
      ? { ...source, ...(extra && { extra }), ...(defaultComplexity && { defaultComplexity }) }
      : undefined;
  const execution: ImageExecutionOptions = generator.resolveOptions
    ? generator.resolveOptions(params)
    : { quality, complexity: complexity ?? defaultComplexity };
  const pixels = /^(\d+)x(\d+)$/i.exec(execution.size ?? "");
  const aspect = /^(\d+):(\d+)$/.exec(execution.aspectRatio ?? "");
  const res = /^(\d+(?:\.\d+)?)K$/i.exec(execution.resolution ?? "");
  let resolution = resolveResolution(source?.width, source?.height);
  if (execution.estimatedDimensions) {
    resolution = execution.estimatedDimensions;
  } else if (pixels) {
    resolution = resolveResolution(Number(pixels[1]), Number(pixels[2]));
  } else if (aspect) {
    // Ratio-based providers choose their own aligned raster dimensions.
    const w = Number(aspect[1]);
    const h = Number(aspect[2]);
    const longEdge = res ? Number(res[1]) * 1024 : 1024;
    resolution = resolveResolution(
      (w / Math.max(w, h)) * longEdge,
      (h / Math.max(w, h)) * longEdge,
    );
  }
  return {
    params,
    execution,
    resolution,
    quality: execution.quality === "xhigh" ? "x-high" : execution.quality,
  };
}
