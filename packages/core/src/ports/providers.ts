import type { ImageGenerator } from "./imagegen";
import type { LLMProvider } from "./llm";

/**
 * 可刷新的服务提供方运行时。模块在每次调用时读取，
 * 这样用户在设置页保存 API 后无需重启服务即可生效。
 */
export interface ProviderRuntime {
  image(): ImageGenerator | undefined;
  llm?(): LLMProvider | undefined;
}
