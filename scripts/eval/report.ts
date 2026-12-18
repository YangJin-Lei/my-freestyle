import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FaceComparison,
  HemDeltaComparison,
  PreviewCandidate,
  PreviewDiagnostic,
  VisualGuideMode,
  z,
} from "../../packages/core/src/index";
import { CostRange } from "./api";
import { JudgeOutcome } from "./vlm-judge";

const ImageMetadata = z.object({
  path: z.string(),
  sha256: z.string(),
  mime: z.string(),
  width: z.number(),
  height: z.number(),
});
const StepSummary = z.object({
  name: z.enum(["apparel", "pose"]),
  provider: z.string().optional(),
  model: z.string().optional(),
  quoteUsd: CostRange,
  referenceImageCount: z.number().int().nonnegative().optional(),
  quoteOnly: z.boolean().optional(),
  cacheHit: z.boolean(),
  durationMs: z.number().nonnegative(),
  submitted: z.boolean(),
  batchId: z.string().optional(),
  candidates: z.array(PreviewCandidate.omit({ url: true })).optional(),
  evaluatorStatus: z.enum(["scored", "skipped", "unavailable"]).optional(),
  hemDeltaComparison: HemDeltaComparison.optional(),
  diagnostics: z.array(PreviewDiagnostic).optional(),
});
export type StepSummary = z.infer<typeof StepSummary>;

const CaseSummary = z.object({
  id: z.string(),
  title: z.string(),
  stage: z.enum(["apparel", "pose"]),
  visualGuideMode: VisualGuideMode.optional(),
  status: z.enum([
    "pending",
    "blocked",
    "quoted",
    "generated",
    "partial",
    "failed",
    "budget_exceeded",
  ]),
  input: z.object({
    subject: ImageMetadata.optional(),
    garment: ImageMetadata.optional(),
    poseAnchor: ImageMetadata.optional(),
    quotationAnchor: ImageMetadata.optional(),
    visualGuide: ImageMetadata.optional(),
    specSha256: z.string(),
  }),
  durationMs: z.number().nonnegative(),
  warnings: z.array(z.string()),
  steps: z.array(StepSummary),
  faces: z.array(FaceComparison.omit({ cropBase64: true })).optional(),
  sheet: z.string().optional(),
  judge: JudgeOutcome.optional(),
});
export type CaseSummary = z.infer<typeof CaseSummary>;

export const RunSummary = z.object({
  schemaVersion: z.literal(1),
  mode: z.enum(["dry-run", "live"]),
  tag: z.string(),
  dataset: z.object({ name: z.string(), sha256: z.string() }),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  maxCostUsd: z.number().nonnegative(),
  reservedUsd: z.number().nonnegative(),
  quotedUsd: CostRange,
  withVlmJudge: z.boolean(),
  budgetStop: z
    .object({
      caseId: z.string(),
      step: z.enum(["apparel", "pose"]),
      nextMaxUsd: z.number().nonnegative(),
    })
    .optional(),
  cases: z.array(CaseSummary),
});
export type RunSummary = z.infer<typeof RunSummary>;

export function markdownCell(text: string | number | undefined): string {
  if (text === undefined) return "—";
  return String(text)
    .replace(/\r?\n/g, " ")
    .replace(
      /[&<>|]/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          "|": "&#124;",
        })[char] ?? char,
    );
}

export function finalStep(entry: CaseSummary): StepSummary | undefined {
  return entry.steps.find((step) => step.name === entry.stage);
}

export function approximateHemError(candidate: NonNullable<StepSummary["candidates"]>[number]) {
  const target = candidate.proportion?.anchor;
  const observed = candidate.objectiveScore?.observedBottomY;
  if (!target || observed == null || target.bottomY <= target.topY) return undefined;
  return Math.abs(observed - target.bottomY) / (target.bottomY - target.topY);
}

export function usd(value: number): string {
  return `$${value.toFixed(4)}`;
}

export function reportMarkdown(run: RunSummary): string {
  const lines = [
    `# 试穿评测 ${markdownCell(run.tag)}`,
    "",
    `考卷 ${markdownCell(run.dataset.name)} · ${run.mode} · ${run.startedAt}`,
    "",
    `累计估价 ${usd(run.quotedUsd.min)}–${usd(run.quotedUsd.max)}。已预留生图上限 ${usd(run.reservedUsd)}，预算 ${usd(run.maxCostUsd)}。`,
  ];
  if (run.budgetStop) {
    lines.push(
      `\n预算熔断发生于 ${run.budgetStop.caseId} / ${run.budgetStop.step}。该步上限 ${usd(run.budgetStop.nextMaxUsd)}。`,
    );
  }
  if (run.withVlmJudge && run.mode === "live") {
    lines.push("\nVLM 使用独立聊天供应商计费。上表预算覆盖生图。");
  }
  lines.push(
    "",
    "| 考题 | 引导模式 | 状态 | 用时 ms | 各阶段报价上限 | 缓存 | 拼图 |",
    "| --- | --- | --- | ---: | --- | --- | --- |",
    ...run.cases.map((entry) => {
      const quote = entry.steps.map((step) => `${step.name} ${usd(step.quoteUsd.max)}`).join(" / ");
      const cache = entry.steps.map((step) => (step.cacheHit ? "命中" : "未命中")).join(" / ");
      return `| ${entry.id} | ${entry.visualGuideMode ?? "off"} | ${entry.status} | ${entry.durationMs} | ${quote || "—"} | ${cache || "—"} | ${entry.sheet ? `[PNG](${entry.sheet})` : "—"} |`;
    }),
  );
  for (const entry of run.cases) {
    lines.push("", `## ${entry.id} · ${markdownCell(entry.title)}`, "");
    for (const [role, image] of Object.entries(entry.input)) {
      if (image && typeof image !== "string") {
        lines.push(`- ${role} · ${image.width}×${image.height} px · ${markdownCell(image.path)}`);
      }
    }
    for (const step of entry.steps) {
      if (!step.candidates?.length) continue;
      lines.push(
        "",
        `### ${step.name} · ${markdownCell(step.model ?? step.provider)} · ${step.evaluatorStatus ?? "—"}`,
        "",
        "| 候选 | 综合分 | 背景分 | 人脸分（批次） | 人脸分（专项） | 人脸余弦 | 目标衣摆 Y | 实测衣摆 Y | 相对误差 | 命中缓存 |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
      );
      for (const candidate of step.candidates) {
        const score = candidate.objectiveScore;
        const face = entry.faces?.find(({ assetId }) => assetId === candidate.assetId);
        const error = approximateHemError(candidate);
        lines.push(
          `| ${candidate.label} ${markdownCell(candidate.specLabel ?? "")} | ${score?.overall ?? "—"} | ${score?.backgroundStability ?? "—"} | ${score?.faceStability ?? "—"} | ${face?.faceStability ?? "—"} | ${face?.faceCosineSimilarity ?? score?.faceCosineSimilarity ?? "—"} | ${candidate.proportion?.anchor.bottomY ?? "—"} | ${score?.observedBottomY ?? "—"} | ${error === undefined ? "—" : `${(error * 100).toFixed(2)}%`} | ${candidate.cached ? "是" : "否"} |`,
        );
      }
      const delta = step.hemDeltaComparison;
      if (delta) {
        lines.push(
          "",
          `A/B 衣摆差 · 目标 ${delta.targetDeltaNorm} · 实测 ${delta.observedDeltaNorm ?? "—"} · 方向 ${delta.directionMatched === null ? "—" : delta.directionMatched ? "一致" : "反向"} · 准确度 ${delta.accuracyScore ?? "—"}`,
        );
      }
      if (step.diagnostics?.length) {
        lines.push(
          "",
          ...step.diagnostics.map(
            ({ variantIndex, code }) => `- 候选 ${variantIndex === 0 ? "A" : "B"} · ${code}`,
          ),
        );
      }
    }
    if (entry.judge?.status === "scored") {
      const { rootCauseNote, ...criteria } = entry.judge.verdict;
      lines.push("", `盲审模型 ${markdownCell(entry.judge.model)}`, "");
      for (const [code, pass] of Object.entries(criteria))
        lines.push(`- ${code} · ${pass ? "Pass" : "Fail"}`);
      lines.push(`- 归因 · ${markdownCell(rootCauseNote)}`);
    }
    if (entry.warnings.length)
      lines.push("", ...entry.warnings.map((warning) => `- ${markdownCell(warning)}`));
  }
  return `${lines.join("\n")}\n`;
}

export async function checkpoint(directory: string, run: RunSummary) {
  const final = join(directory, "summary.json");
  const staged = join(directory, ".summary.tmp");
  await writeFile(staged, `${JSON.stringify(run, null, 2)}\n`);
  await rename(staged, final);
  await writeFile(join(directory, "report.md"), reportMarkdown(run));
}
