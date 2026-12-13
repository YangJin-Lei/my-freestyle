import { createOpenAILLMProvider, type OpenAILLMProvider } from "@freestyle/adapter-llm-openai";
import type { AssetStore, DataClass } from "@freestyle/core";
import type { ResolvedProvider } from "@freestyle/platform";

export const LLM_DATA_CLASSES: readonly DataClass[] = [
  "photos",
  "body_metrics",
  "foot_metrics",
  "head_face_metrics",
  "purchase_history",
  "product_images",
];

export interface LLMProviderFactoryDeps {
  readonly assets?: AssetStore;
  readonly createAuditedFetch: (
    adapterId: string,
    dataClasses: readonly DataClass[],
  ) => typeof fetch;
}

function resolveOpenAICompatBaseURL(provider: ResolvedProvider): string {
  const base = provider.baseURL.replace(/\/+$/, "");
  if (provider.flavor === "gemini" && !base.endsWith("/openai")) {
    return `${base}/openai`;
  }
  return base;
}

export function buildLLMProvider(
  provider: ResolvedProvider,
  deps: LLMProviderFactoryDeps,
): OpenAILLMProvider {
  return createOpenAILLMProvider({
    id: provider.id,
    label: provider.label,
    baseURL: resolveOpenAICompatBaseURL(provider),
    model: provider.model,
    apiKey: provider.apiKey,
    extra: provider.extra,
    assets: deps.assets,
    fetch: deps.createAuditedFetch(provider.id, LLM_DATA_CLASSES),
  });
}
