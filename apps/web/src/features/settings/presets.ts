import type { ProviderFlavor, ProviderKind } from "../../api";

export interface ModelOption {
  readonly value: string;
  readonly label: string;
}

export interface ProviderPreset {
  id: string;
  label: string;
  baseURL: string;
  model: string;
  mode?: "generations" | "edits";
  size?: string;
  quality?: string;
  aspectRatio?: string;
  apiKeyEnv?: string;
  flavor?: ProviderFlavor;
  modelOptions?: readonly ModelOption[];
}

export const GEMINI_IMAGE_MODELS: readonly ModelOption[] = [
  { value: "gemini-2.5-flash-image", label: "Nano Banana（gemini-2.5-flash-image）" },
  {
    value: "gemini-3.1-flash-image-preview",
    label: "Nano Banana 2（gemini-3.1-flash-image-preview）",
  },
  {
    value: "gemini-nano-banana-3",
    label: "Nano Banana 3（gemini-nano-banana-3）",
  },
];

export const OPENROUTER_IMAGE_MODELS: readonly ModelOption[] = [
  {
    value: "openai/gpt-image-2.6-sunburst",
    label: "openai/gpt-image-2.6-sunburst（写实与人物一致性最强）",
  },
  {
    value: "openai/gpt-image-2.6-flare",
    label: "openai/gpt-image-2.6-flare（2.6 极速档）",
  },
  {
    value: "openai/gpt-image-2.5-flare",
    label: "openai/gpt-image-2.5-flare（约 ¥0.04/张，高频试稿最省钱）",
  },
  {
    value: "google/gemini-nano-banana-3",
    label: "google/gemini-nano-banana-3（最新 Nano Banana 3，出图快、局部精修准）",
  },
  {
    value: "google/gemini-3.1-flash-image",
    label: "google/gemini-3.1-flash-image（Nano Banana 2）",
  },
];

export const OPENAI_IMAGE_MODELS: readonly ModelOption[] = [
  {
    value: "gpt-image-2.6-sunburst",
    label: "gpt-image-2.6-sunburst（推荐：人物一致性与细节最强，适合正式试穿与整套组合）",
  },
  { value: "gpt-image-2.6-flare", label: "gpt-image-2.6-flare（极速：快速试稿）" },
  { value: "gpt-image-1.5", label: "gpt-image-1.5（兼容）" },
  { value: "gpt-image-1", label: "gpt-image-1（兼容默认）" },
];

export const OPENAI_IMAGE_COMPLEXITIES: readonly ModelOption[] = [
  { value: "", label: "默认不指定（兼容所有模型）" },
  { value: "low", label: "low（低 · 最保原图）" },
  { value: "medium", label: "medium（中 · 多件组合）" },
  { value: "high", label: "high（高）" },
  { value: "auto", label: "auto（自动）" },
];

export const GEMINI_ASPECT_RATIOS = ["9:16", "3:4", "1:1"] as const;

export const OPENAI_IMAGE_SIZES = ["1024x1536", "1024x1024", "1536x1024"] as const;

export const OPENAI_IMAGE_QUALITIES = ["low", "medium", "high"] as const;

export const OPENROUTER_IMAGE_RESOLUTIONS = ["1K", "2K", "4K"] as const;

export const IMAGE_PRESETS: ProviderPreset[] = [
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI（免费档）",
    baseURL: "",
    model: "@cf/black-forest-labs/flux-1-schnell",
    apiKeyEnv: "CLOUDFLARE_API_TOKEN",
    flavor: "cloudflare",
  },
  {
    id: "openai",
    label: "OpenAI GPT Image",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-image-2.6-sunburst",
    mode: "edits",
    size: "1024x1536",
    quality: "medium",
    apiKeyEnv: "OPENAI_API_KEY",
    flavor: "openai",
    modelOptions: OPENAI_IMAGE_MODELS,
  },
  {
    id: "doubao",
    label: "字节豆包 Seedream",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seedream-4-0-250828",
    mode: "generations",
    apiKeyEnv: "ARK_API_KEY",
  },
  {
    id: "dashscope",
    label: "阿里通义万相",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "wanx2.1-t2i-turbo",
    mode: "generations",
    apiKeyEnv: "DASHSCOPE_API_KEY",
  },
  {
    id: "hunyuan",
    label: "腾讯混元",
    baseURL: "https://api.hunyuan.cloud.tencent.com/v1",
    model: "hunyuan-image",
    mode: "generations",
    apiKeyEnv: "HUNYUAN_API_KEY",
  },
  {
    id: "google",
    label: "Google Gemini（Nano Banana）",
    baseURL: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash-image",
    flavor: "gemini",
    aspectRatio: "3:4",
    apiKeyEnv: "GEMINI_API_KEY",
    modelOptions: GEMINI_IMAGE_MODELS,
  },
  {
    id: "openrouter",
    label: "OpenRouter（聚合直连）",
    baseURL: "https://openrouter.ai/api/v1",
    model: "openai/gpt-image-2.6-sunburst",
    flavor: "openrouter",
    aspectRatio: "9:16",
    quality: "medium",
    apiKeyEnv: "OPENROUTER_API_KEY",
    modelOptions: OPENROUTER_IMAGE_MODELS,
  },
];

export const TEXT_PRESETS: ProviderPreset[] = [
  {
    id: "cloudflare-text",
    label: "Cloudflare Workers AI（免费档）",
    baseURL: "",
    model: "@cf/meta/llama-3.1-8b-instruct",
    apiKeyEnv: "CLOUDFLARE_API_TOKEN",
    flavor: "cloudflare",
  },
  {
    id: "openrouter-text",
    label: "OpenRouter",
    baseURL: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4.1-mini",
    apiKeyEnv: "OPENROUTER_API_KEY",
    flavor: "openrouter",
  },
  {
    id: "openai-text",
    label: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    apiKeyEnv: "OPENAI_API_KEY",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseURL: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    apiKeyEnv: "DEEPSEEK_API_KEY",
  },
  {
    id: "qwen",
    label: "阿里通义千问",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    apiKeyEnv: "DASHSCOPE_API_KEY",
  },
  {
    id: "doubao-text",
    label: "字节豆包",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seed-1-6-250615",
    apiKeyEnv: "ARK_API_KEY",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4.5",
    apiKeyEnv: "ZHIPU_API_KEY",
  },
];

export const VIDEO_PRESETS: ProviderPreset[] = [
  {
    id: "doubao-video",
    label: "字节 Seedance",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seedance-1-0-pro-250528",
    apiKeyEnv: "ARK_API_KEY",
  },
];

export function presetsOf(kind: ProviderKind): ProviderPreset[] {
  if (kind === "image") {
    return IMAGE_PRESETS;
  }
  if (kind === "text") {
    return TEXT_PRESETS;
  }
  return VIDEO_PRESETS;
}
