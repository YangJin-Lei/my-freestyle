import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createFitEvaluator } from "../../apps/server/src/adapters/fit-evaluator";
import type {
  ContactSheetRequest,
  PreviewGenerateResult,
  VisualGuideMode,
} from "../../packages/core/src/index";
import { createEvalApi, type GenerationCapability, localServerUrl } from "./api";
import { type FixtureImage, loadDataset, type PreparedCase, preflightCase } from "./dataset";
import { blindGallery, decodeSheet, imageDimensions, readImage, toEvaluatorImage } from "./images";
import { type CaseSummary, checkpoint, type RunSummary, type StepSummary, usd } from "./report";
import { configuredVlmJudge, type Judge } from "./vlm-judge";

export interface EvalOptions {
  readonly dataset: string;
  readonly server: string;
  readonly evaluator: string;
  readonly cases?: readonly string[];
  readonly live: boolean;
  readonly maxCostUsd: number;
  readonly withVlmJudge: boolean;
  readonly vlmModel?: string;
  readonly tag: string;
  readonly visualGuideMode?: VisualGuideMode;
}

const help = `Usage: pnpm eval:run --dataset <path> [--dry-run | --live]
  --server <url>          App loopback origin, default http://127.0.0.1:3456
  --evaluator <url>       Fit evaluator origin, default http://127.0.0.1:8765
  --cases <id1,id2>        Only run the named cases
  --max-cost-usd <number> Image-generation budget, default 1.0
  --with-vlm-judge        Opt in to the separately billed vision chat judge in live mode
  --vlm-model <model>     Override the configured text provider's model
  --tag <label>          Label the run directory
`;

function optionsFrom(argv: readonly string[]): EvalOptions | undefined {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      dataset: { type: "string" },
      server: { type: "string", default: "http://127.0.0.1:3456" },
      evaluator: {
        type: "string",
        default: process.env.FREESTYLE_EVALUATOR_URL || "http://127.0.0.1:8765",
      },
      cases: { type: "string" },
      live: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "max-cost-usd": { type: "string", default: "1.0" },
      "with-vlm-judge": { type: "boolean", default: false },
      "vlm-model": { type: "string" },
      tag: { type: "string", default: "run" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return undefined;
  if (!values.dataset) throw new Error("--dataset is required");
  if (values.live && values["dry-run"])
    throw new Error("--dry-run and --live are mutually exclusive");
  const cases = values.cases?.split(",").map((id) => id.trim());
  if (cases?.some((id) => !id)) throw new Error("--cases requires nonempty IDs");
  const budget = values["max-cost-usd"];
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(budget))
    throw new Error("--max-cost-usd must be a nonnegative number");
  return {
    dataset: values.dataset,
    server: values.server,
    evaluator: values.evaluator,
    cases,
    live: values.live,
    maxCostUsd: Number(budget),
    withVlmJudge: values["with-vlm-judge"],
    vlmModel: values["vlm-model"]?.trim() || undefined,
    tag: values.tag,
  };
}

const dollars = 10_000;

function quoteUnits(price: number): number {
  const nearest = Math.round(price * dollars);
  const units = price <= nearest / dollars ? nearest : nearest + 1;
  if (!Number.isSafeInteger(units) || units < 0) throw new Error("invalid_cost_precision");
  return units;
}

function boundedFraming(width: number, height: number) {
  const scale = Math.min(1, 4096 / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function elapsed(start: number): number {
  return Math.round(performance.now() - start);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown_error";
}

async function rereadFixture(dataset: string, photo: FixtureImage) {
  const current = await readImage(resolve(dirname(dataset), photo.path));
  if (current.sha256 !== photo.sha256) throw new Error("fixture_changed_after_preflight");
  return { ...current, path: photo.path };
}

type EvalApi = ReturnType<typeof createEvalApi>;
type EvalProvider = NonNullable<ReturnType<typeof createFitEvaluator>>;
type Generation = Extract<PreviewGenerateResult, { status: "succeeded" }>;

async function finishCase(
  data: PreparedCase,
  entry: CaseSummary,
  generated: Generation,
  originals: {
    readonly subjectId: string;
    readonly subject: Buffer;
    readonly garment: Buffer;
    readonly poseAnchor?: Awaited<ReturnType<EvalApi["download"]>>;
  },
  services: { readonly api: EvalApi; readonly evaluator: EvalProvider; readonly judge?: Judge },
  directory: string,
) {
  const { spec } = data;
  try {
    const faces = await services.api.compareFaces({
      subjectAssetId: originals.subjectId,
      candidateAssetIds: generated.candidates.map(({ assetId }) => assetId),
      subjectHeadTopY: spec.anchors.headTopY,
      returnCrops: true,
    });
    if (faces.available) {
      entry.faces = faces.candidates.map(({ cropBase64: _crop, ...face }) => face);
      for (const face of entry.faces) {
        for (const warning of face.warnings ?? [])
          entry.warnings.push(`${warning} (${face.assetId})`);
      }
    } else entry.warnings.push(`compare_faces:${faces.reason}`);
  } catch {
    entry.warnings.push("compare_faces:evaluator_unavailable");
  }

  let sheetRequest: ContactSheetRequest;
  const originalSubject = toEvaluatorImage(originals.subject, data.subject?.mime ?? "image/png");
  const anchors = entry.stage === "apparel" ? spec.anchors : undefined;
  try {
    const candidates = await Promise.all(
      generated.candidates.map(async (candidate) => {
        const photo = await services.api.download(candidate.assetId);
        const top = candidate.proportion?.anchor.topY;
        return {
          ...toEvaluatorImage(photo.bytes, photo.mime),
          variantIndex: candidate.variantIndex,
          targetBottomY: candidate.proportion?.anchor.bottomY,
          anchorTopY: top !== undefined && top >= 0 && top <= 1 ? top : undefined,
          headTopY: anchors?.headTopY,
          footBottomY: anchors?.footBottomY,
        };
      }),
    );
    sheetRequest = {
      stage: entry.stage,
      subject: originals.poseAnchor
        ? toEvaluatorImage(originals.poseAnchor.bytes, originals.poseAnchor.mime)
        : originalSubject,
      garment: toEvaluatorImage(originals.garment, data.garment?.mime ?? "image/png"),
      candidates,
    };
    const sheet = await services.evaluator.renderContactSheet?.(sheetRequest);
    if (!sheet) throw new Error("evaluator_unavailable");
    const filename = `${spec.id}.png`;
    await writeFile(join(directory, filename), decodeSheet(sheet.pngBase64));
    entry.sheet = filename;
  } catch (error) {
    entry.warnings.push(`contact_sheet:${errorMessage(error)}`);
    if (services.judge)
      entry.judge = { status: "unavailable", reason: "contact_sheet_unavailable" };
    return;
  }

  if (services.judge) {
    try {
      const neutral = await services.evaluator.renderContactSheet?.({
        ...sheetRequest,
        stage: "outfit",
        subject: originalSubject,
        candidates: sheetRequest.candidates.map(
          ({ targetBottomY: _target, ...candidate }) => candidate,
        ),
      });
      if (!neutral) throw new Error("blind_sheet_unavailable");
      const png = blindGallery(decodeSheet(neutral.pngBase64), 2 + generated.candidates.length);
      entry.judge = await services.judge(png, {
        pose: entry.stage === "pose",
        hemZone: spec.expectedHemZone,
        candidateLengths: generated.candidates.map(({ label }) => ({
          label,
          lengthCm:
            label === "B"
              ? (spec.compareGarment?.garmentLengthCm ?? spec.garment.garmentLengthCm)
              : spec.garment.garmentLengthCm,
        })),
      });
    } catch {
      entry.judge = { status: "unavailable", reason: "blind_sheet_unavailable" };
    }
    if (entry.judge.status === "unavailable")
      entry.warnings.push(`vlm_judge:${entry.judge.reason}`);
  }
}

export async function runEval(
  options: EvalOptions,
  deps: {
    readonly outputRoot?: string;
    readonly confirmationKey?: string;
    readonly judge?: Judge;
  } = {},
) {
  if (!Number.isFinite(options.maxCostUsd) || options.maxCostUsd < 0)
    throw new Error("invalid_max_cost_usd");
  const server = localServerUrl(options.server);
  const dataset = await loadDataset(options.dataset, options.cases);
  const prepared: PreparedCase[] = [];
  for (const spec of dataset.cases) {
    prepared.push(await preflightCase(dataset.filename, spec, options.visualGuideMode));
  }
  const tag =
    options.tag
      .trim()
      .replace(/[^a-z0-9_-]+/gi, "-")
      .slice(0, 64) || "run";
  const outputRoot = deps.outputRoot ?? resolve(import.meta.dirname, "../../docs/output/eval-runs");
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, "-");
  const directory = join(outputRoot, `${stamp}-${tag}`);
  await mkdir(outputRoot, { recursive: true });
  let runDirectory = directory;
  try {
    await mkdir(runDirectory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    runDirectory = `${directory}-${randomUUID().slice(0, 8)}`;
    await mkdir(runDirectory);
  }

  const run: RunSummary = {
    schemaVersion: 1,
    mode: options.live ? "live" : "dry-run",
    tag,
    startedAt,
    dataset: { name: dataset.name, sha256: dataset.sha256 },
    maxCostUsd: options.maxCostUsd,
    reservedUsd: 0,
    quotedUsd: { min: 0, max: 0 },
    withVlmJudge: options.withVlmJudge,
    cases: prepared.map(
      ({ spec, issues, subject, garment, poseAnchor, quotationAnchor, visualGuide }) => ({
        id: spec.id,
        title: spec.title,
        stage: spec.pose ? "pose" : "apparel",
        visualGuideMode: spec.visualGuideMode ?? "off",
        status: issues.some(({ severity }) => severity === "error") ? "blocked" : "pending",
        input: {
          subject,
          garment,
          poseAnchor,
          quotationAnchor,
          visualGuide,
          specSha256: createHash("sha256").update(JSON.stringify(spec)).digest("hex"),
        },
        steps: [],
        durationMs: 0,
        warnings: issues.map(({ severity, role, message }) => `${severity} · ${role} · ${message}`),
      }),
    ),
  };
  await checkpoint(runDirectory, run);

  const api = createEvalApi(
    server,
    deps.confirmationKey ?? process.env.FREESTYLE_EVAL_CONFIRMATION_KEY?.trim(),
  );
  const evaluator = createFitEvaluator({
    enabled: true,
    baseUrl: options.evaluator,
  });
  const judge =
    options.live && options.withVlmJudge
      ? (deps.judge ?? configuredVlmJudge(options.vlmModel))
      : undefined;
  let reserved = 0;
  let quotedMin = 0;
  let quotedMax = 0;

  async function step(
    entry: CaseSummary,
    name: StepSummary["name"],
    capability: GenerationCapability,
    input: Record<string, unknown>,
    quoteOnly?: boolean,
  ): Promise<Generation | undefined> {
    const start = performance.now();
    const quote = await api.estimate(capability, input);
    const max = quoteUnits(quote.estimatedCostUsd.max);
    quoteUnits(quote.estimatedCostUsd.min);
    quotedMin += Math.round(quote.estimatedCostUsd.min * dollars);
    quotedMax += max;
    run.quotedUsd = { min: quotedMin / dollars, max: quotedMax / dollars };
    const info: StepSummary = {
      name,
      provider: quote.provider,
      model: quote.model,
      quoteUsd: quote.estimatedCostUsd,
      referenceImageCount: quote.costBreakdown?.referenceImageCount,
      quoteOnly,
      cacheHit: quote.cacheHit,
      submitted: false,
      durationMs: elapsed(start),
    };
    entry.steps.push(info);
    if (!options.live) return undefined;
    if ((reserved + max) / dollars > run.maxCostUsd) {
      run.budgetStop = { caseId: entry.id, step: name, nextMaxUsd: max / dollars };
      entry.status = "budget_exceeded";
      entry.warnings.push("generation_budget_exceeded");
      return undefined;
    }
    const token = await api.confirm(capability);
    reserved += max;
    run.reservedUsd = reserved / dollars;
    info.submitted = true;
    await checkpoint(runDirectory, run);
    try {
      const result = await api.generate(capability, input, token);
      info.batchId = result.batchId;
      entry.warnings.push(...(result.warnings ?? []));
      if (result.status !== "succeeded")
        throw new Error(`generation_${result.status}:${result.message}`);
      if (result.candidates.length === 0) throw new Error("generation_empty");
      info.candidates = result.candidates.map(({ url: _url, ...candidate }) => candidate);
      info.evaluatorStatus = result.evaluatorStatus;
      info.hemDeltaComparison = result.hemDeltaComparison;
      info.diagnostics = result.diagnostics;
      return result;
    } finally {
      info.durationMs = elapsed(start);
    }
  }

  for (const [index, data] of prepared.entries()) {
    const entry = run.cases[index];
    if (!entry || entry.status === "blocked" || !data.subject || !data.garment) continue;
    const start = performance.now();
    const { spec } = data;
    try {
      const subject = await rereadFixture(dataset.filename, data.subject);
      const garment = await rereadFixture(dataset.filename, data.garment);
      const [subjectId, garmentId, visualGuideAssetId] = await Promise.all([
        api.upload(subject),
        spec.pose?.anchor ? undefined : api.upload(garment),
        data.visualGuide
          ? rereadFixture(dataset.filename, data.visualGuide).then(api.upload)
          : undefined,
      ]);
      const candidateCount = spec.compareGarment ? 2 : (spec.candidateCount ?? 1);
      const first = garmentId
        ? await step(entry, "apparel", "preview.generate", {
            scene: "apparel",
            subjectAssetId: subjectId,
            referenceAssetIds: [garmentId],
            candidateCount,
            abMode: spec.compareGarment ? "compare_spec" : "same_spec",
            compareGarment: spec.compareGarment,
            garment: spec.garment,
            notes: spec.notes,
            quality: spec.quality,
            visualGuideMode: entry.visualGuideMode,
            visualGuideAssetId,
            forceRefresh: spec.forceRefresh,
            ...boundedFraming(subject.width, subject.height),
            calibration: {
              photo: { imageWidth: subject.width, imageHeight: subject.height },
              photoMode: spec.photoMode,
              anchors: spec.anchors,
              body: spec.body,
              garment: spec.garment,
            },
          })
        : undefined;

      let output = first;
      let poseAnchor: Awaited<ReturnType<EvalApi["download"]>> | undefined;
      if (spec.pose && !run.budgetStop) {
        let anchor = first?.candidates.find(({ variantIndex }) => variantIndex === 0)?.assetId;
        let dimensions = { width: subject.width, height: subject.height };
        if (data.poseAnchor) {
          const fixture = await rereadFixture(dataset.filename, data.poseAnchor);
          poseAnchor = fixture;
          dimensions = { width: fixture.width, height: fixture.height };
          anchor = await api.upload(fixture);
          if (anchor === subjectId) throw new Error("pose_requires_distinct_identity_reference");
        } else if (options.live) {
          if (!anchor) throw new Error("pose_requires_candidate_a");
          poseAnchor = await api.download(anchor);
          dimensions = imageDimensions(poseAnchor.bytes);
        } else {
          if (data.quotationAnchor) {
            const fixture = await rereadFixture(dataset.filename, data.quotationAnchor);
            anchor = await api.upload(fixture);
          } else {
            anchor = garmentId;
          }
          if (anchor === subjectId)
            throw new Error("dry_run_pose_requires_distinct_quotation_anchor");
          entry.warnings.push("pose_quote_uses_surrogate_anchor_and_bypasses_cache");
        }
        output = await step(
          entry,
          "pose",
          "preview.derivePose",
          {
            anchorResultAssetId: anchor,
            originalSubjectAssetId: subjectId,
            posePreset: spec.pose.preset,
            customPoseNote: spec.pose.note,
            framing: spec.pose.framing,
            scenePresetId: spec.pose.scenePresetId,
            candidateCount: data.poseAnchor ? candidateCount : undefined,
            sourceDimensions: dimensions,
            quality: spec.quality,
            forceRefresh: !options.live || spec.forceRefresh,
          },
          !options.live && !data.poseAnchor,
        );
      }
      if (!run.budgetStop) {
        if (output && evaluator) {
          await finishCase(
            data,
            entry,
            output,
            {
              subjectId,
              subject: subject.bytes,
              garment: garment.bytes,
              poseAnchor,
            },
            { api, evaluator, judge },
            runDirectory,
          );
        }
        const benchmarkResult = data.poseAnchor ? output : first;
        entry.status = !options.live
          ? "quoted"
          : benchmarkResult && benchmarkResult.candidates.length < candidateCount
            ? "partial"
            : "generated";
      }
    } catch (error) {
      entry.status = entry.steps.some(({ candidates }) => candidates?.length)
        ? "partial"
        : "failed";
      entry.warnings.push(errorMessage(error));
    } finally {
      entry.durationMs = elapsed(start);
      await checkpoint(runDirectory, run);
    }
    if (run.budgetStop) break;
  }
  run.finishedAt = new Date().toISOString();
  await checkpoint(runDirectory, run);
  return { run, directory: runDirectory };
}

async function main() {
  const options = optionsFrom(process.argv.slice(2));
  if (!options) {
    console.log(help);
    return;
  }
  const { run, directory } = await runEval(options);
  console.log(
    `${run.mode} · ${run.cases.length} cases · quoted ${usd(run.quotedUsd.max)} · reserved ${usd(run.reservedUsd)}\n${directory}`,
  );
  for (const entry of run.cases) {
    for (const warning of entry.warnings) console.error(`[${entry.id}] ${warning}`);
  }
  if (run.budgetStop) process.exitCode = 2;
  else if (
    run.cases.some(
      ({ status }) => status === "blocked" || status === "failed" || status === "partial",
    )
  ) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
