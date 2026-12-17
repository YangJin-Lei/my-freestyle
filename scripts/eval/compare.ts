import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  approximateHemError,
  type CaseSummary,
  finalStep,
  markdownCell,
  RunSummary,
} from "./report";
import { judgeCriteria } from "./vlm-judge";

type Pair = readonly [CaseSummary, CaseSummary];
type CaseMetric = (entry: CaseSummary) => number | undefined;

function mean(values: readonly (number | undefined)[]): number | undefined {
  const available = values.filter((value): value is number => value !== undefined);
  if (available.length) return available.reduce((sum, value) => sum + value, 0) / available.length;
}

function pairedValues(pairs: readonly Pair[], metric: CaseMetric) {
  const before: number[] = [];
  const after: number[] = [];
  for (const [a, b] of pairs) {
    const first = metric(a);
    const next = metric(b);
    if (first !== undefined && next !== undefined) {
      before.push(first);
      after.push(next);
    }
  }
  return { before: mean(before), after: mean(after), count: before.length };
}

function metricRow(
  label: string,
  before?: number,
  after?: number,
  count?: number,
  unit = "",
  precision = 2,
) {
  const format = (value: number | undefined) =>
    value === undefined ? "—" : `${value.toFixed(precision)}${unit}`;
  const delta = before === undefined || after === undefined ? undefined : after - before;
  const signed = delta === undefined ? "—" : `${delta > 0 ? "+" : ""}${format(delta)}`;
  return `| ${label} | ${format(before)} | ${format(after)} | ${signed} | ${count ?? "—"} |`;
}

const overall: CaseMetric = (entry) =>
  mean(finalStep(entry)?.candidates?.map(({ objectiveScore }) => objectiveScore?.overall) ?? []);
const cosine: CaseMetric = (entry) =>
  mean(
    finalStep(entry)?.candidates?.map(
      ({ assetId, objectiveScore }) =>
        entry.faces?.find((face) => face.assetId === assetId)?.faceCosineSimilarity ??
        objectiveScore?.faceCosineSimilarity,
    ) ?? [],
  );
const hemError: CaseMetric = (entry) => {
  const apparel = entry.steps.find(({ name }) => name === "apparel");
  const error = mean(apparel?.candidates?.map(approximateHemError) ?? []);
  return error === undefined ? undefined : error * 100;
};
const duration: CaseMetric = (entry) => (entry.steps.length ? entry.durationMs : undefined);

function cost(entry: CaseSummary, mode: RunSummary["mode"]) {
  const steps = entry.steps.filter(({ submitted }) => mode === "dry-run" || submitted);
  if (!steps.length) return undefined;
  return steps.reduce((sum, { quoteUsd }) => sum + quoteUsd.max, 0);
}

export function compareRuns(before: RunSummary, after: RunSummary): string {
  const other = new Map(after.cases.map((entry) => [entry.id, entry]));
  const comparable: Pair[] = [];
  const differentInputs: string[] = [];
  const changedSpec: string[] = [];
  for (const entry of before.cases) {
    const next = other.get(entry.id);
    if (!next) continue;
    const stable =
      entry.stage === next.stage &&
      entry.input.subject?.sha256 &&
      entry.input.subject.sha256 === next.input.subject?.sha256 &&
      entry.input.garment?.sha256 &&
      entry.input.garment.sha256 === next.input.garment?.sha256;
    if (!stable) {
      differentInputs.push(entry.id);
      continue;
    }
    comparable.push([entry, next]);
    if (entry.input.specSha256 !== next.input.specSha256) changedSpec.push(entry.id);
  }
  const table = "| 指标 | A | B | Δ (B − A) | 配对数 |";
  const divide = "| --- | ---: | ---: | ---: | ---: |";
  const rows = [
    "# 跨轮试穿评测对比",
    "",
    `A · ${markdownCell(before.tag)} · ${before.mode}`,
    "",
    `B · ${markdownCell(after.tag)} · ${after.mode}`,
    "",
    `按考题 ID、阶段和两张输入图的 SHA-256 配对，共 ${comparable.length} 题。只对两轮均有数据的题目计算各指标。`,
    "",
    table,
    divide,
  ];
  for (const [label, metric, unit, decimals] of [
    ["综合分", overall, "", 2],
    ["人脸余弦相似度", cosine, "", 4],
    ["衣摆相对误差", hemError, "%", 2],
    ["单题用时", duration, " ms", 0],
  ] as const) {
    const values = pairedValues(comparable, metric);
    rows.push(metricRow(label, values.before, values.after, values.count, unit, decimals));
  }
  const sameMode = before.mode === after.mode;
  const costPairs = comparable.filter(
    ([a, b]) => cost(a, before.mode) !== undefined && cost(b, after.mode) !== undefined,
  );
  if (sameMode) {
    rows.push(
      metricRow(
        "单题费用上限 (USD)",
        mean(costPairs.map(([entry]) => cost(entry, before.mode))),
        mean(costPairs.map(([, entry]) => cost(entry, after.mode))),
        costPairs.length,
        "",
        4,
      ),
    );
  }
  for (const criterion of judgeCriteria) {
    const values = pairedValues(comparable, ({ judge }) =>
      judge?.status === "scored" ? (judge.verdict[criterion] ? 100 : 0) : undefined,
    );
    rows.push(metricRow(criterion, values.before, values.after, values.count, "%", 1));
  }
  if (differentInputs.length)
    rows.push("", `图像或阶段变化，已排除 · ${differentInputs.map(markdownCell).join(", ")}`);
  if (changedSpec.length)
    rows.push("", `相同图像但考卷参数有变化 · ${changedSpec.map(markdownCell).join(", ")}`);
  if (!sameMode) rows.push("", "两轮执行模式不同，费用增量省略。");
  rows.push("", "## 单题变化", "", table, divide);
  for (const [a, b] of comparable) {
    rows.push(
      metricRow(`${markdownCell(a.id)} 用时`, duration(a), duration(b), undefined, " ms", 0),
    );
    if (sameMode)
      rows.push(
        metricRow(
          `${markdownCell(a.id)} 费用上限 (USD)`,
          cost(a, before.mode),
          cost(b, after.mode),
          undefined,
          "",
          4,
        ),
      );
  }
  return `${rows.join("\n")}\n`;
}

async function main(argv: readonly string[]) {
  const [before, after] = argv;
  if (!before || !after || argv.length !== 2) {
    console.log("Usage: pnpm eval:compare <run-a/summary.json> <run-b/summary.json>");
    process.exitCode = argv.includes("--help") ? 0 : 1;
    return;
  }
  const runs = await Promise.all(
    [before, after].map(async (file) => RunSummary.parse(JSON.parse(await readFile(file, "utf8")))),
  );
  const [a, b] = runs;
  if (a && b) console.log(compareRuns(a, b));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "compare_failed");
    process.exitCode = 1;
  });
}
