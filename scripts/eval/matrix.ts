import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { defaultApparelComplexity, VisualGuideMode, z } from "../../packages/core/src/index";
import {
  createProviderStore,
  createProxyAwareFetch,
  loadConfig,
  resolveProxyConfig,
} from "../../packages/platform/src/index";
import { createEvalApi } from "./api";
import { loadDataset, preflightCase } from "./dataset";
import { imageDimensions, readImage } from "./images";
import { guideRecord, matrixEvaluatorUrl } from "./matrix-evaluator";
import { type MatrixRow, type MatrixSummary, matrixReport } from "./matrix-report";
import { type MatrixModel, startMatrixServer } from "./matrix-server";
import { finalStep, RunSummary } from "./report";
import { runEval } from "./runner";

const root = resolve(import.meta.dirname, "../../docs/output/eval-runs");
const safeId = z.string().regex(/^[a-z0-9_-]+$/i);
const Model = z.strictObject({
  id: safeId,
  model: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  quality: z.literal("medium").optional(),
  resolution: z.enum(["1K", "2K"]).optional(),
  complexity: z.enum(["low", "medium", "high"]).optional(),
  visualGuideMode: VisualGuideMode.optional(),
  maxPerImageUsd: z.number().positive().max(0.7),
  optional: z.boolean().optional(),
});
const Spec = z.strictObject({
  dataset: z.string().min(1),
  baseline: z.string().optional(),
  additionalBaselines: z
    .array(
      z.strictObject({
        id: safeId,
        directory: z.string().min(1),
        visualGuideMode: VisualGuideMode,
      }),
    )
    .optional(),
  models: z.array(Model).min(1).max(12),
});
const Endpoint = z.object({
  input_image_role: z.string().optional(),
  supported_parameters: z.object({
    input_references: z.object({ max: z.number() }).optional(),
    aspect_ratio: z.object({ values: z.array(z.string()) }).optional(),
    quality: z.object({ values: z.array(z.string()) }).optional(),
    resolution: z.object({ values: z.array(z.string()) }).optional(),
  }),
  allowed_passthrough_parameters: z.array(z.string()).optional(),
  output_modalities: z.array(z.object({ type: z.string() })),
  pricing: z.array(z.object({ billable: z.string(), unit: z.string(), cost_usd: z.number() })),
});
const Receipt = z.object({
  httpStatus: z.number().optional(),
  costUsd: z.number().nonnegative().optional(),
  durationMs: z.number(),
  sha256: z.string().optional(),
  error: z.string().optional(),
  errorCategory: z.string().optional(),
  providerErrorCode: z.number().optional(),
  quality: z.string().optional(),
  resolution: z.string().optional(),
  complexity: z.string().optional(),
  promptSha256: z.string().optional(),
  visualGuideMode: VisualGuideMode.optional(),
  referenceSha256: z.array(z.string()).optional(),
});
const Note = z.object({ id: z.string(), after: z.array(z.boolean()).length(6) });
const ProviderMetrics = z.object({
  calls: z.array(
    z.object({
      caseId: z.string(),
      costUsd: z.number().optional(),
      durationMs: z.number().optional(),
      outputSha256: z.string().optional(),
    }),
  ),
});
const budgetUnits = (usd: number) => Math.ceil(usd * 1_000_000 - 1e-8);
const json = async (path: string): Promise<unknown> =>
  JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
const isPresent = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const errorText = (error: unknown) => (error instanceof Error ? error.message : "unknown_error");

function routeSupports(
  endpoint: z.infer<typeof Endpoint>,
  model: MatrixModel,
  referenceCount: number,
) {
  const p = endpoint.supported_parameters;
  return (
    endpoint.input_image_role === "edit" &&
    (p.input_references?.max ?? 0) >= referenceCount &&
    endpoint.output_modalities.some(({ type }) => type === "image") &&
    p.aspect_ratio?.values.includes("2:3") &&
    endpoint.pricing.some(({ billable }) => billable === "output_image") &&
    (!model.quality || p.quality?.values.includes(model.quality)) &&
    (!model.resolution || p.resolution?.values.includes(model.resolution)) &&
    (!model.complexity || endpoint.allowed_passthrough_parameters?.includes("complexity"))
  );
}

async function discover(model: MatrixModel, referenceCount: number, fetcher: typeof fetch) {
  const response = await fetcher(
    `https://openrouter.ai/api/v1/images/models/${model.model}/endpoints`,
    {
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    },
  );
  if (!response.ok) throw new Error(`image_directory_http_${response.status}`);
  const { endpoints } = z
    .object({ id: z.literal(model.model), endpoints: z.array(Endpoint) })
    .parse(await response.json());
  const eligible = endpoints.filter((endpoint) => routeSupports(endpoint, model, referenceCount));
  if (!eligible.length)
    throw new Error(`no_supported_image_edit_endpoint_for_${referenceCount}_references`);
  return eligible;
}

async function main() {
  const { values } = parseArgs({
    options: {
      matrix: { type: "string", default: resolve(root, "model-matrix-fixtures/matrix.json") },
      models: { type: "string" },
      cases: { type: "string" },
      "dry-run": { type: "boolean" },
      live: { type: "boolean" },
      "max-cost-usd": { type: "string", default: "0.70" },
      tag: { type: "string", default: "model-matrix" },
      review: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "matrix.ts [--matrix <json>] [--models <ids>] [--cases <ids>] [--dry-run | --live] [--max-cost-usd <usd>] [--tag <label>] [--review <run-directory>]",
    );
    return;
  }
  if (values.review) {
    if (values.live) throw new Error("review_does_not_generate");
    await matrixReport(resolve(values.review));
    return;
  }
  if (values.live && values["dry-run"]) throw new Error("dry_run_and_live_are_exclusive");
  const cap = Number(values["max-cost-usd"]);
  if (!Number.isFinite(cap) || cap < 0 || cap > 0.7)
    throw new Error("matrix_budget_must_be_0_to_0.70");
  const live = values.live === true;
  const tag = safeId.parse(values.tag);
  const spec = Spec.parse(await json(values.matrix));
  const specPath = dirname(resolve(values.matrix));
  const selection = values.models?.split(",").map((id) => id.trim());
  const models = spec.models.filter(
    (m) => !selection || selection.includes(m.id) || selection.includes(m.model),
  );
  if (!models.length || selection?.some((id) => !models.some((m) => m.id === id || m.model === id)))
    throw new Error("unknown_matrix_model");
  if (new Set(models.map((m) => m.id)).size !== models.length)
    throw new Error("duplicate_matrix_model_id");
  const dataset = await loadDataset(
    resolve(specPath, spec.dataset),
    values.cases?.split(",").map((id) => id.trim()),
  );
  const cases = await Promise.all(
    dataset.cases.map((entry) => preflightCase(dataset.filename, entry)),
  );
  for (const { spec: entry, issues, subject, garment, poseAnchor } of cases) {
    if (
      issues.some((issue) => issue.severity === "error") ||
      !subject ||
      !garment ||
      !entry.subject.sha256 ||
      !entry.garmentImage.sha256 ||
      entry.candidateCount !== 1 ||
      !entry.forceRefresh ||
      entry.compareGarment ||
      (entry.pose && (!poseAnchor || !entry.pose.anchor?.sha256))
    ) {
      throw new Error(`matrix_requires_single_hashed_candidate_inputs:${entry.id}`);
    }
  }

  const { config, homeDir } = loadConfig();
  const providers = createProviderStore({ config, homeDir });
  const provider = providers.resolveImage();
  if (
    provider?.flavor !== "openrouter" ||
    new URL(provider.baseURL).origin !== "https://openrouter.ai"
  ) {
    throw new Error("matrix_requires_configured_openrouter");
  }
  const proxy = resolveProxyConfig({ config });
  const { fetch: remote } = createProxyAwareFetch(proxy);
  const health = z
    .object({ capabilities: z.object({ faceEmbedding: z.literal(true) }) })
    .parse(
      await (
        await fetch(`${matrixEvaluatorUrl}/health`, { signal: AbortSignal.timeout(5000) })
      ).json(),
    );
  const directory = join(root, `${new Date().toISOString().replace(/[:.]/g, "-")}-${tag}`);
  await mkdir(directory, { recursive: true });
  const summary: MatrixSummary = {
    mode: live ? "live" : "dry-run",
    capUsd: cap,
    startedAt: new Date().toISOString(),
    datasetSha256: dataset.sha256,
    faceEmbedding: health.capabilities.faceEmbedding,
    proxyOrigin: proxy.proxyOrigin,
    vlmConfigured: Boolean(providers.resolveText()),
    estimatedUsd: 0,
    plannedReserveUsd: 0,
    reservedUsd: 0,
    accountedUsd: 0,
    receiptsUsd: 0,
    rows: [],
    catalog: {},
  };
  const save = async () => {
    await writeFile(join(directory, "matrix-summary.json"), JSON.stringify(summary, null, 2));
  };
  await save();
  const options = {
    dataset: dataset.filename,
    evaluator: matrixEvaluatorUrl,
    withVlmJudge: false,
  };
  const baselines = [
    ...(spec.baseline
      ? [{ id: "sunburst-default", directory: spec.baseline, visualGuideMode: "off" as const }]
      : []),
    ...(spec.additionalBaselines ?? []),
  ];
  const runIds = [...baselines, ...models].map(({ id }) => id);
  if (new Set(runIds).size !== runIds.length) throw new Error("duplicate_matrix_config_id");
  for (const baseline of baselines) {
    const base = resolve(specPath, baseline.directory);
    const historical = RunSummary.parse(await json(join(base, "summary.json")));
    const billing = ProviderMetrics.parse(await json(join(base, "provider-metrics.json")));
    const judgeFile = join(base, "manual-judge.json");
    const review = (await isPresent(judgeFile))
      ? z.object({ cases: z.array(Note) }).parse(await json(judgeFile))
      : undefined;
    for (const { spec: c, subject, garment, poseAnchor } of cases) {
      const prior = historical.cases.find((x) => x.id === c.id);
      const candidate = prior && finalStep(prior)?.candidates?.[0];
      if (
        !prior ||
        !candidate ||
        prior.input.subject?.sha256 !== subject?.sha256 ||
        prior.input.garment?.sha256 !== garment?.sha256 ||
        prior.input.poseAnchor?.sha256 !== poseAnchor?.sha256
      ) {
        throw new Error(`matrix_baseline_fixture_mismatch:${c.id}`);
      }
      const call = billing.calls.find((x) => x.caseId === c.id);
      const image = join(base, `${c.id}-result.png`);
      const data = await readImage(image);
      if (call?.outputSha256 && data.sha256 !== call.outputSha256)
        throw new Error("baseline_image_hash_mismatch");
      summary.rows.push({
        config: baseline.id,
        caseId: c.id,
        model: "openai/gpt-image-2.6-sunburst",
        quality: "medium",
        visualGuideMode: baseline.visualGuideMode,
        referenceImageCount: baseline.visualGuideMode === "off" ? 2 : 3,
        status: "baseline",
        image: relative(directory, image),
        costUsd: call?.costUsd,
        durationMs: call?.durationMs,
        background: candidate.objectiveScore?.backgroundStability,
        observedBottomY: candidate.objectiveScore?.observedBottomY ?? undefined,
        cosine:
          prior.faces?.[0]?.faceCosineSimilarity ?? candidate.objectiveScore?.faceCosineSimilarity,
        judge: review?.cases.find((row) => row.id === c.id)?.after,
        targetBottomY: candidate.proportion?.anchor.bottomY,
        width: data.width,
        height: data.height,
      });
    }
  }

  const planned: { model: MatrixModel; rows: MatrixRow[]; inputs: typeof cases }[] = [];
  let coreQuote = 0;
  for (const model of [...models].sort(
    (a, b) => Number(Boolean(a.optional)) - Number(Boolean(b.optional)),
  )) {
    const inputs = await Promise.all(
      dataset.cases.map((entry) => preflightCase(dataset.filename, entry, model.visualGuideMode)),
    );
    const apparelComplexity = model.complexity ?? defaultApparelComplexity(model.model);
    const rows = inputs.map(
      ({ spec: entry }): MatrixRow => ({
        config: model.id,
        caseId: entry.id,
        model: model.model,
        quality: model.quality ?? model.resolution,
        complexity: entry.pose ? model.complexity : apparelComplexity,
        visualGuideMode: entry.visualGuideMode ?? "off",
        referenceImageCount: !entry.visualGuideMode || entry.visualGuideMode === "off" ? 2 : 3,
        status: "skipped",
      }),
    );
    summary.rows.push(...rows);
    if (model.optional && coreQuote > 0.45) {
      for (const row of rows) row.reason = "required_configs_quote_exceeds_0.45";
      continue;
    }
    try {
      if (
        inputs.some(
          ({ spec: entry, issues }) =>
            issues.some(({ severity }) => severity === "error") ||
            (entry.visualGuideMode === "client_composite" && !entry.visualGuideImage?.sha256),
        )
      ) {
        throw new Error("matrix_requires_valid_hashed_visual_guide_inputs");
      }
      summary.catalog[model.id] = await discover(
        {
          ...model,
          complexity: inputs.some(({ spec }) => !spec.pose) ? apparelComplexity : model.complexity,
        },
        Math.max(...rows.map((row) => row.referenceImageCount ?? 2)),
        remote,
      );
      const server = await startMatrixServer(model, provider.apiKey, proxy);
      try {
        const quote = await runEval(
          {
            ...options,
            server: server.base,
            cases: cases.map((c) => c.spec.id),
            live: false,
            visualGuideMode: model.visualGuideMode,
            maxCostUsd: cap,
            tag: `${model.id}-quote`,
          },
          { outputRoot: directory },
        );
        for (const row of rows) {
          const result = quote.run.cases.find((c) => c.id === row.caseId);
          const step = result?.steps[0];
          if (
            result?.status !== "quoted" ||
            result.steps.length !== 1 ||
            !step ||
            step.model !== model.model ||
            step.cacheHit ||
            (row.visualGuideMode !== "off" &&
              step.referenceImageCount !== row.referenceImageCount) ||
            step.quoteUsd.max <= 0
          ) {
            row.reason = result?.warnings.join(", ") || "unusable_single_stage_quote";
            continue;
          }
          if (row.visualGuideMode === "auto_server") {
            const input = inputs.find(({ spec: entry }) => entry.id === row.caseId);
            const hashes = [input?.subject?.sha256, input?.garment?.sha256];
            if (
              !hashes.every((hash): hash is string => Boolean(hash)) ||
              !(await isPresent(guideRecord(server.home, hashes)))
            ) {
              row.reason = "matrix_local_visual_guide_missing";
              continue;
            }
          }
          row.quoteUsd = step.quoteUsd.max;
          const reserve = budgetUnits(step.quoteUsd.max * 1.12 + 0.005) / 1_000_000;
          if (reserve > model.maxPerImageUsd) {
            row.reason = "per_image_limit";
            continue;
          }
          row.reserveUsd = reserve;
          row.status = "quoted";
        }
        if (!model.optional) coreQuote += rows.reduce((sum, row) => sum + (row.quoteUsd ?? 0), 0);
        planned.push({ model, rows, inputs });
      } finally {
        await server.close();
      }
    } catch (error) {
      for (const row of rows) if (row.status === "skipped") row.reason = errorText(error);
    }
    await save();
  }
  summary.estimatedUsd = summary.rows.reduce((sum, row) => sum + (row.quoteUsd ?? 0), 0);
  summary.plannedReserveUsd =
    summary.rows.reduce((sum, row) => sum + budgetUnits(row.reserveUsd ?? 0), 0) / 1_000_000;
  const requiredQuotesReady = models
    .filter((model) => !model.optional)
    .every((model) =>
      summary.rows.filter((row) => row.config === model.id).every((row) => row.status === "quoted"),
    );
  if (summary.plannedReserveUsd > cap || !requiredQuotesReady) {
    summary.budgetStop = requiredQuotesReady
      ? "matrix_plan_exceeds_budget"
      : "matrix_required_quote_unavailable";
  }
  await save();

  let charged = 0;
  const promptHashes = new Map<string, string>();
  if (live && !summary.budgetStop) {
    // Do not consume the tag until every required quote has passed the budget gate.
    await writeFile(join(root, `.${tag}.live-attempt`), summary.startedAt, { flag: "wx" });
    for (const { model, rows, inputs } of planned) {
      if (!rows.some((row) => row.status === "quoted")) continue;
      let server: Awaited<ReturnType<typeof startMatrixServer>> | undefined;
      try {
        server = await startMatrixServer(model, provider.apiKey, proxy);
        const api = createEvalApi(new URL(server.base));
        for (const row of rows) {
          if (row.status !== "quoted" || row.reserveUsd === undefined) continue;
          const hold = budgetUnits(row.reserveUsd);
          if (charged + hold > Math.floor(cap * 1_000_000)) {
            row.status = "skipped";
            row.reason = "matrix_budget_exceeded";
            continue;
          }
          const input = inputs.find((c) => c.spec.id === row.caseId);
          if (!input?.subject || !input.garment) throw new Error("matrix_input_disappeared");
          const references = input.poseAnchor
            ? [input.poseAnchor.sha256, input.subject.sha256]
            : [input.subject.sha256, input.garment.sha256];
          if (row.visualGuideMode === "client_composite" && input.visualGuide) {
            references.push(input.visualGuide.sha256);
          }
          const promptKey = `${row.caseId}/${row.visualGuideMode}`;
          const permit = join(server.home, "permit.json");
          await writeFile(
            permit,
            JSON.stringify({
              ...model,
              id: row.caseId,
              complexity: row.complexity,
              references,
              visualGuideMode: row.visualGuideMode,
              promptSha256: promptHashes.get(promptKey),
            }),
          );
          summary.reservedUsd = (budgetUnits(summary.reservedUsd) + hold) / 1_000_000;
          row.status = "submitted";
          await save();
          try {
            const result = await runEval(
              {
                ...options,
                server: server.base,
                cases: [row.caseId],
                live: true,
                visualGuideMode: model.visualGuideMode,
                maxCostUsd: row.reserveUsd,
                tag: `${model.id}-${row.caseId}`,
              },
              { outputRoot: directory, confirmationKey: server.token },
            );
            const entry = result.run.cases[0];
            const candidate = entry && finalStep(entry)?.candidates?.[0];
            row.status = candidate ? "generated" : "failed";
            row.reason = entry?.warnings.join(", ") || undefined;
            row.details = relative(directory, join(result.directory, "summary.json"));
            if (candidate) {
              const asset = await api.download(candidate.assetId);
              const image = imageDimensions(asset.bytes);
              row.width = image.width;
              row.height = image.height;
              row.image = `${row.config}-${row.caseId}${extname(`x.${image.mime.split("/")[1]}`)}`;
              await writeFile(join(directory, row.image), asset.bytes);
              Object.assign(row, {
                background: candidate.objectiveScore?.backgroundStability,
                observedBottomY: candidate.objectiveScore?.observedBottomY ?? undefined,
                targetBottomY: candidate.proportion?.anchor.bottomY,
                cosine:
                  entry.faces?.[0]?.faceCosineSimilarity ??
                  candidate.objectiveScore?.faceCosineSimilarity,
              });
            }
          } catch (error) {
            row.status = "failed";
            row.reason = errorText(error);
          } finally {
            await rm(permit, { force: true });
            const attempted = await isPresent(join(server.home, `${row.caseId}.attempt`));
            const receiptPath = join(server.home, `${row.caseId}.receipt.json`);
            if (await isPresent(receiptPath)) {
              const receipt = Receipt.parse(await json(receiptPath));
              row.receipt = receipt;
              if (receipt.promptSha256) promptHashes.set(promptKey, receipt.promptSha256);
              row.durationMs = receipt.durationMs;
              row.costUsd = receipt.costUsd;
              if (
                row.image &&
                receipt.sha256 &&
                (await readImage(join(directory, row.image))).sha256 !== receipt.sha256
              ) {
                row.status = "failed";
                row.reason = "provider_output_hash_mismatch";
              }
            }
            if (row.costUsd !== undefined) summary.receiptsUsd += row.costUsd;
            charged +=
              row.costUsd === undefined ? (attempted ? hold : 0) : budgetUnits(row.costUsd);
            summary.accountedUsd = charged / 1_000_000;
            if (row.costUsd !== undefined && budgetUnits(row.costUsd) > hold) {
              summary.budgetStop = "matrix_receipt_exceeds_cell_reserve";
            }
            await save();
          }
          if (summary.budgetStop) break;
        }
      } catch (error) {
        for (const row of rows)
          if (row.status === "quoted") {
            row.status = "skipped";
            row.reason = errorText(error);
          }
      } finally {
        await server?.close();
      }
      if (summary.budgetStop) break;
    }
  }
  summary.finishedAt = new Date().toISOString();
  await save();
  await matrixReport(directory);
  console.log(
    `${summary.mode} · quote $${summary.estimatedUsd.toFixed(4)} · billed $${summary.receiptsUsd.toFixed(6)}\n${directory}`,
  );
  if (
    summary.budgetStop ||
    summary.rows.some(
      (row) =>
        row.status === "failed" ||
        (row.status === "skipped" && row.reason !== "required_configs_quote_exceeds_0.45"),
    )
  )
    process.exitCode = 1;
}

void main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
