import type { ProviderKind } from "../../api";

export interface ProviderPreset {
  id: string;
  label: string;
  baseURL: string;
  model: string;
  mode?: "generations" | "edits";
  size?: string;
  apiKeyEnv?: string;
  flavor?: "cloudflare";
}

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
    model: "gpt-image-1",
    mode: "edits",
    apiKeyEnv: "OPENAI_API_KEY",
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
    label: "Google Gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash-image",
    mode: "generations",
    apiKeyEnv: "GEMINI_API_KEY",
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
