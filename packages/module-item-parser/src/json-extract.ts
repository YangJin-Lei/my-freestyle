import type { z } from "@freestyle/sdk";

/**
 * 容错提取 LLM 响应中的 JSON 片段（支持 Markdown ```json 代码块与前后包裹文本）并以 Zod 校验。
 */
export function parseLlmJson<S extends z.ZodTypeAny>(
  raw: string,
  schema: S,
): z.infer<S> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  const candidates: string[] = [trimmed];
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    candidates.push(fenceMatch[1].trim());
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      const checked = schema.safeParse(parsed);
      if (checked.success) {
        return checked.data;
      }
    } catch {
      // 尝试下一个候选切片
    }
  }
  return undefined;
}
