import { randomUUID } from "node:crypto";
import {
  defineCapability,
  EvaluatorPreferenceSummary,
  type FitEvaluatorPort,
  type ModuleRegistrar,
  type PreferenceFeedback,
  PreferenceProfileInput,
  type PreferenceReasonCode,
  RecordPreferenceInput,
  RecordPreferenceResult,
  UserPreferenceProfile,
} from "@freestyle/sdk";

interface FeedbackRow {
  readonly feedback_id: string;
  readonly created_at: string;
  readonly feedback_json: string;
}

const DAYS_60_MS = 60 * 24 * 60 * 60 * 1000;
const PRIOR_WEIGHT = 4;
const FIT_EASE: ReadonlyMap<string, number> = new Map([
  ["slim", -4],
  ["regular", 0],
  ["relaxed", 5],
  ["loose", 5],
  ["oversized", 6],
]);
const FIT_ZH: ReadonlyMap<string, string> = new Map([
  ["slim", "修身"],
  ["regular", "常规"],
  ["relaxed", "宽松"],
  ["loose", "宽松"],
  ["oversized", "廓形宽松"],
]);
const COMPLEXITY_ZH = { low: "低", medium: "中", high: "高" } as const;
const DRAPE: ReadonlyMap<string, string> = new Map([
  ["slim", "favor a closer drape around the chest and waist"],
  ["regular", "favor a regular drape around the chest and waist"],
  ["relaxed", "favor a relaxed drape around the chest and waist"],
  ["loose", "favor a relaxed drape around the chest and waist"],
  ["oversized", "favor an oversized drape around the chest and waist"],
]);
const REASON_HINTS: Record<PreferenceReasonCode, string> = {
  better_fit: "prioritize realistic garment fit",
  accurate_length: "prioritize accurate garment length",
  better_face: "preserve facial identity and detail",
  better_texture: "preserve the fabric texture",
  natural_pose: "favor a natural pose",
  better_lighting: "preserve consistent lighting",
};

function addVote<T>(votes: Map<T, number>, label: T, weight: number): void {
  votes.set(label, (votes.get(label) ?? 0) + weight);
}

function topLabel<T extends string>(votes: Map<T, number>): T | undefined {
  return [...votes].sort(([a, wa], [b, wb]) => wb - wa || (a < b ? -1 : 1))[0]?.[0];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getBias(
  observations: readonly { signal: number; weight: number }[],
  min: number,
  max: number,
): number {
  const evidence = observations.reduce(
    (sum, { signal, weight }) => sum + clamp(signal, min, max) * weight,
    0,
  );
  const weight = observations.reduce((sum, observation) => sum + observation.weight, PRIOR_WEIGHT);
  return Number(clamp(evidence / weight, min, max).toFixed(2)) || 0;
}

function isGarment({ stage }: PreferenceFeedback) {
  return stage === "apparel" || stage === "outfit";
}

function measurementKey({ category, selectedSize }: PreferenceFeedback) {
  return JSON.stringify([category?.toLowerCase(), selectedSize?.toLowerCase()]);
}

function measurementBaselines(
  feedback: readonly PreferenceFeedback[],
  field: "garmentChestCm" | "garmentLengthCm",
) {
  const groups = new Map<string, number[]>();
  for (const entry of feedback) {
    const value = entry[field];
    if (!isGarment(entry) || value === undefined) continue;
    const key = measurementKey(entry);
    const group = groups.get(key) ?? [];
    group.push(value);
    groups.set(key, group);
  }
  const baselines = new Map<string, number>();
  for (const [key, values] of groups) {
    if (values.length < 3) continue;
    values.sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    const upper = values[middle] ?? 0;
    baselines.set(key, values.length % 2 ? upper : upper / 2 + (values[middle - 1] ?? 0) / 2);
  }
  return baselines;
}

function fallback(
  feedback: readonly PreferenceFeedback[],
  totalSelections: number,
  category?: string,
): UserPreferenceProfile {
  const categoryKey = category?.toLowerCase();
  const latest = Math.max(...feedback.map(({ createdAt }) => createdAt));
  const chestBaselines = measurementBaselines(feedback, "garmentChestCm");
  const lengthBaselines = measurementBaselines(feedback, "garmentLengthCm");
  const reasonCounts = new Map<PreferenceReasonCode, number>();
  const reasonVotes = new Map<PreferenceReasonCode, number>();
  const fits = new Map<string, number>();
  const complexities = new Map<keyof typeof COMPLEXITY_ZH, number>();
  const chest: { signal: number; weight: number }[] = [];
  const length: { signal: number; weight: number }[] = [];

  for (const entry of feedback) {
    const fit = entry.fit?.toLowerCase();
    const complexity = entry.complexity?.toLowerCase();
    const categoryWeight = categoryKey && categoryKey === entry.category?.toLowerCase() ? 1.5 : 1;
    const weight = 2 ** (-(latest - entry.createdAt) / DAYS_60_MS) * categoryWeight;
    for (const code of new Set(entry.reasons)) {
      addVote(reasonCounts, code, 1);
      addVote(reasonVotes, code, weight);
    }
    if (complexity === "low" || complexity === "medium" || complexity === "high") {
      addVote(
        complexities,
        complexity,
        weight * (entry.reasons.includes("better_texture") ? 1.15 : 1),
      );
    }
    if (!isGarment(entry)) continue;
    const fitWeight = weight * (entry.reasons.includes("better_fit") ? 1.25 : 1);
    if (fit) addVote(fits, fit, fitWeight);

    const key = measurementKey(entry);
    const chestBaseline = chestBaselines.get(key);
    let signal = fit ? FIT_EASE.get(fit) : undefined;
    if (chestBaseline !== undefined && entry.garmentChestCm !== undefined) {
      const delta = clamp(entry.garmentChestCm - chestBaseline, -6, 8);
      signal = signal === undefined ? delta : 0.75 * signal + 0.25 * delta;
    }
    if (signal !== undefined) chest.push({ signal, weight: fitWeight });
    const lengthBaseline = lengthBaselines.get(key);
    if (lengthBaseline !== undefined && entry.garmentLengthCm !== undefined) {
      length.push({
        signal: entry.garmentLengthCm - lengthBaseline,
        weight: weight * (entry.reasons.includes("accurate_length") ? 1.35 : 1),
      });
    }
  }

  const topReasons = [...reasonCounts]
    .sort(
      ([a, ca], [b, cb]) =>
        (reasonVotes.get(b) ?? 0) - (reasonVotes.get(a) ?? 0) || cb - ca || (a < b ? -1 : 1),
    )
    .map(([code, count]) => ({ code, count }));
  const preferredFit = topLabel(fits);
  const preferredComplexity = topLabel(complexities);
  const chestEaseBiasCm = getBias(chest, -6, 8);
  const lengthBiasCm = getBias(length, -5, 5);
  const firstReason = topReasons[0]?.code;
  const cues = [
    preferredFit && DRAPE.get(preferredFit),
    firstReason && REASON_HINTS[firstReason],
    preferredComplexity && `favor ${preferredComplexity} rendering complexity`,
  ].filter(Boolean);
  const zh = [`已记录 ${totalSelections} 次 A/B 选择`];
  const en = [
    `${totalSelections} A/B ${totalSelections === 1 ? "selection" : "selections"} recorded`,
  ];
  if (preferredFit) {
    zh.push(`偏好${FIT_ZH.get(preferredFit) ?? preferredFit}版型`);
    en.push(`preferred fit: ${preferredFit}`);
  }
  if (preferredComplexity) {
    zh.push(`偏好${COMPLEXITY_ZH[preferredComplexity]}渲染复杂度`);
    en.push(`preferred rendering complexity: ${preferredComplexity}`);
  }
  const signed = (number: number) => (number > 0 ? `+${number}` : String(number));
  if (chestEaseBiasCm) {
    zh.push(`胸围余量倾向 ${signed(chestEaseBiasCm)} cm`);
    en.push(`chest ease bias ${signed(chestEaseBiasCm)} cm`);
  }
  if (lengthBiasCm) {
    zh.push(`衣长倾向 ${signed(lengthBiasCm)} cm`);
    en.push(`length bias ${signed(lengthBiasCm)} cm`);
  }
  return {
    totalSelections,
    source: "ts_fallback",
    preferredFit,
    preferredComplexity,
    chestEaseBiasCm,
    lengthBiasCm,
    topReasons,
    promptHint:
      totalSelections >= 3
        ? `Subtle user preference: ${cues.join(", ") || "favor a natural, consistent try-on"} while honoring calibrated hem and shoulder boundaries.`
        : undefined,
    summaryZh: `${zh.join("，")}。`,
    summaryEn: `${en.join(", ")}.`,
  };
}

export function registerPreferenceCapabilities(
  registrar: ModuleRegistrar,
  evaluator?: FitEvaluatorPort,
) {
  const { repository } = registrar;

  async function summarize(
    category?: string,
    minimumSelections = 1,
  ): Promise<UserPreferenceProfile> {
    const rows = await repository.all<FeedbackRow & { total: number }>(
      `SELECT feedback_id, created_at, feedback_json, COUNT(*) OVER () AS total
       FROM preview_preference_feedback
       ORDER BY created_at DESC, rowid DESC LIMIT 200`,
    );
    const totalSelections = rows[0]?.total ?? 0;
    const feedback = rows.map(({ feedback_id, created_at, feedback_json }) => ({
      ...RecordPreferenceInput.parse(JSON.parse(feedback_json)),
      feedbackId: feedback_id,
      createdAt: Date.parse(created_at),
    }));
    if (evaluator && totalSelections >= minimumSelections) {
      try {
        const parsed = EvaluatorPreferenceSummary.safeParse(
          await evaluator.summarizePreferences({ category, feedback }),
        );
        if (parsed.success) {
          return {
            ...parsed.data,
            source: "python_evaluator",
            totalSelections,
            chestEaseBiasCm: clamp(parsed.data.chestEaseBiasCm, -6, 8),
            lengthBiasCm: clamp(parsed.data.lengthBiasCm, -5, 5),
          };
        }
      } catch {
        // Preference history remains usable when the evaluator is unavailable.
      }
    }
    return fallback(feedback, totalSelections, category);
  }

  registrar.capability(
    defineCapability({
      id: "preview.recordPreference",
      risk: "write",
      input: RecordPreferenceInput,
      output: RecordPreferenceResult,
      handler: async (input, ctx) => {
        const feedbackId = randomUUID();
        const feedback = { ...input, reasons: [...new Set(input.reasons)] };
        await repository.run(
          `INSERT INTO preview_preference_feedback
           (feedback_id, batch_id, stage, category, created_at, feedback_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            feedbackId,
            input.batchId,
            input.stage,
            input.category ?? null,
            ctx.now().toISOString(),
            JSON.stringify(feedback),
          ],
        );
        const profile = await summarize(input.category);
        return {
          recorded: true as const,
          feedbackId,
          totalSelections: profile.totalSelections,
          profile,
        };
      },
    }),
  );

  registrar.capability(
    defineCapability({
      id: "preview.getPreferenceProfile",
      risk: "read",
      input: PreferenceProfileInput.default({}),
      output: UserPreferenceProfile,
      handler: (input) => summarize(input.category),
    }),
  );

  return async (category?: string): Promise<string | undefined> => {
    const profile = await summarize(category, 3);
    if (profile.totalSelections < 3) return undefined;
    return profile.promptHint?.replace(/\s+/g, " ").trim().slice(0, 400) || undefined;
  };
}
