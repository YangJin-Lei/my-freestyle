import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { type VisualGuideMode, z } from "../../packages/core/src/index";
import { markdownCell } from "./report";

export interface MatrixRow {
  config: string;
  caseId: string;
  model: string;
  quality?: string;
  complexity?: string;
  visualGuideMode?: VisualGuideMode;
  referenceImageCount?: number;
  status: string;
  quoteUsd?: number;
  reserveUsd?: number;
  costUsd?: number;
  durationMs?: number;
  cosine?: number;
  background?: number;
  observedBottomY?: number;
  targetBottomY?: number;
  width?: number;
  height?: number;
  judge?: boolean[];
  reason?: string;
  image?: string;
  details?: string;
  receipt?: object;
}

export interface MatrixSummary {
  mode: "live" | "dry-run";
  capUsd: number;
  startedAt: string;
  finishedAt?: string;
  datasetSha256: string;
  faceEmbedding: boolean;
  proxyOrigin?: string;
  vlmConfigured: boolean;
  estimatedUsd: number;
  plannedReserveUsd: number;
  reservedUsd: number;
  accountedUsd: number;
  receiptsUsd: number;
  budgetStop?: string;
  rows: MatrixRow[];
  catalog: Record<string, unknown>;
}

const Review = z.object({
  rows: z.array(
    z.object({
      config: z.string(),
      caseId: z.string(),
      manualY: z.number().min(0).max(1),
      targetY: z.number().min(0).max(1).optional(),
      judge: z.array(z.boolean()).length(6),
      note: z.string().optional(),
    }),
  ),
});

export async function matrixReport(directory: string) {
  const summary = JSON.parse(
    await readFile(join(directory, "matrix-summary.json"), "utf8"),
  ) as MatrixSummary;
  let review: z.infer<typeof Review> | undefined;
  try {
    review = Review.parse(
      JSON.parse(await readFile(join(directory, "manual-review.json"), "utf8")),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const merged = summary.rows.map((row) => {
    const item = review?.rows.find((x) => x.caseId === row.caseId && x.config === row.config);
    const y = item?.manualY ?? row.observedBottomY;
    const target = item?.targetY ?? row.targetBottomY;
    const errorPx = y === undefined || target === undefined ? undefined : (y - target) * 1536;
    return {
      ...row,
      manualY: item?.manualY,
      errorPx,
      errorCm: errorPx === undefined ? undefined : errorPx / 8.4796,
      judge: item?.judge ?? row.judge,
      note: item?.note,
    };
  });
  await writeFile(join(directory, "matrix-ranked.json"), JSON.stringify(merged, null, 2));
  const pairs: { id: string; path: string; blind: string }[] = [];
  if (summary.mode === "live" || merged.some((row) => row.status === "baseline" && row.image)) {
    const output = await promisify(execFile)(process.env.EVAL_MATRIX_PYTHON ?? "python", [
      "-B",
      join(import.meta.dirname, "matrix-visual.py"),
      directory,
    ]);
    pairs.push(...(JSON.parse(output.stdout) as { id: string; path: string; blind: string }[]));
  }
  const fmt = (value: number | undefined, precision: number) =>
    value === undefined ? "—" : value.toFixed(precision);
  const price = (value: number | undefined) => (value === undefined ? "—" : `$${fmt(value, 6)}`);
  const rate = (row: (typeof merged)[number]) => row.judge?.filter(Boolean).length;
  const missingReceipts = summary.rows.filter(
    (row) => row.receipt && row.costUsd === undefined,
  ).length;
  const lines = [
    "# OpenRouter 模型矩阵",
    "",
    `模式 ${summary.mode}。估价上限 $${summary.estimatedUsd.toFixed(4)}，含缓冲的计划预留 $${summary.plannedReserveUsd.toFixed(4)}，硬上限 $${summary.capUsd.toFixed(2)}。已回报费用合计 $${summary.receiptsUsd.toFixed(6)}，有 ${missingReceipts} 个出站回执缺少计费字段。含未知费用保守占用 $${summary.accountedUsd.toFixed(6)}。基线复用费用为零，表中基线单价为历史实付。`,
    ...(summary.budgetStop ? ["", `预算守卫 · ${summary.budgetStop}`] : []),
    "",
    "衣摆误差按同一 1536 px 标定画幅投影，正值向下。在人工复核可用时采用人工衣摆，纯差分及颜色引导读数单独保留。盲审六项依次为防品牌、下装保护、衣摆、衣物保真、肢体、人脸。",
    "",
    "| 考题 | 配置 | 模型 | 质量 / complexity | 引导 / 参考图数 | 状态 | 单张估价 | 实付 | 生图耗时 s | 评估器 Y | 人工 Y | 衣摆偏差 px / cm | ArcFace | 背景 | 六项 | 原图 |",
    "| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    ...merged.map((row) => {
      const millis = row.durationMs;
      const judgment = row.judge?.map((value) => (value ? "P" : "F")).join("/") ?? "—";
      return `| ${row.caseId} | ${row.config} | ${row.model} | ${row.quality ?? "default"} / ${row.complexity ?? "default"} | ${row.visualGuideMode ?? "off"} / ${row.referenceImageCount ?? "—"} | ${row.status} | ${price(row.quoteUsd)} | ${price(row.costUsd)} | ${fmt(millis === undefined ? undefined : millis / 1000, 2)} | ${fmt(row.observedBottomY, 5)} | ${fmt(row.manualY, 5)} | ${fmt(row.errorPx, 1)} / ${fmt(row.errorCm, 2)} | ${fmt(row.cosine, 5)} | ${fmt(row.background, 1)} | ${judgment} | ${row.image ? `[图](${row.image.replaceAll("\\", "/")})` : "—"} |`;
    }),
    "",
    "## 性价比",
    "",
  ];
  for (const id of new Set(merged.map((r) => r.caseId))) {
    const available = merged.filter((r) => r.caseId === id && r.costUsd && r.judge);
    available.sort((a, b) => (rate(b) ?? 0) / (b.costUsd ?? 1) - (rate(a) ?? 0) / (a.costUsd ?? 1));
    const best = available[0];
    if (best && available.length >= 2)
      lines.push(
        `- ${id} 的每美元通过项以 ${best.config} 居首，${rate(best)} / 6 项通过，单张 ${price(best.costUsd)}。`,
      );
    if (available.length < 2)
      lines.push(`- ${id} 的实付与盲审配对不足两组，性价比暂不可横向排序。`);
  }
  const annotated = merged.filter((r) => r.reason || r.note);
  if (annotated.length)
    lines.push(
      "",
      "## 诊断",
      "",
      ...annotated.map((r) => `- ${r.config} / ${r.caseId}。 ${markdownCell(r.note ?? r.reason)}`),
    );
  if (pairs.length)
    lines.push(
      "",
      "## 跨模型拼图",
      "",
      ...pairs.map(({ id, path, blind }) => `- [${id}](${path}) · [匿名图](${blind})`),
    );
  await writeFile(join(directory, "matrix-report.md"), `${lines.join("\n")}\n`);
}
