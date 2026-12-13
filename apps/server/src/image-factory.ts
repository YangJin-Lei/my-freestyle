import {
  DATA_CLASSES as CLOUDFLARE_IMAGE_DATA_CLASSES,
  createCloudflareImageGenerator,
} from "@freestyle/adapter-cloudflare-image";
import {
  createGeminiImageGenerator,
  DATA_CLASSES as GEMINI_IMAGE_DATA_CLASSES,
} from "@freestyle/adapter-gemini-image";
import {
  createOpenAIImageGenerator,
  DATA_CLASSES as OPENAI_IMAGE_DATA_CLASSES,
} from "@freestyle/adapter-openai-image";
import type { AssetStore, DataClass, ImageGenerator, JobStore } from "@freestyle/core";
import type { ResolvedProvider } from "@freestyle/platform";

export interface ImageGeneratorFactoryDeps {
  readonly assets: AssetStore;
  readonly jobStore: JobStore;
  readonly createAuditedFetch: (
    adapterId: string,
    dataClasses: readonly DataClass[],
  ) => typeof fetch;
}

export function buildImageGenerator(
  provider: ResolvedProvider,
  deps: ImageGeneratorFactoryDeps,
): ImageGenerator {
  const common = {
    id: provider.id,
    label: provider.label,
    baseURL: provider.baseURL,
    model: provider.model,
    apiKey: provider.apiKey,
    size: provider.size,
    extra: provider.extra,
    jobs: deps.jobStore,
  };

  if (provider.flavor === "cloudflare") {
    return createCloudflareImageGenerator({
      ...common,
      fetch: deps.createAuditedFetch(provider.id, [...CLOUDFLARE_IMAGE_DATA_CLASSES]),
    });
  }

  if (provider.flavor === "gemini") {
    return createGeminiImageGenerator({
      ...common,
      aspectRatio: provider.aspectRatio,
      assets: deps.assets,
      fetch: deps.createAuditedFetch(provider.id, [...GEMINI_IMAGE_DATA_CLASSES]),
    });
  }

  return createOpenAIImageGenerator({
    ...common,
    mode: provider.mode,
    referenceField: provider.referenceField,
    quality: provider.quality,
    assets: deps.assets,
    fetch: deps.createAuditedFetch(provider.id, [...OPENAI_IMAGE_DATA_CLASSES]),
  });
}
