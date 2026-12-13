export * from "./proportion";

export function clamp01(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

export interface MarginOptions {
  readonly ideal: number;
  readonly tolerance: number;
}

export function marginScore(value: number, options: MarginOptions): number {
  const distance = Math.abs(value - options.ideal);
  const tolerance = Math.max(options.tolerance, Number.EPSILON);
  return clamp01(1 - distance / tolerance);
}

export interface BiasEstimate {
  readonly bias: number;
  readonly sampleSize: number;
  readonly effectiveWeight: number;
}

/**
 * 用有界先验收缩估计品牌偏差：样本少时向先验靠拢，避免小样本过拟合。
 */
export function shrinkBias(samples: readonly number[], prior: number, strength = 4): BiasEstimate {
  const sampleSize = samples.length;
  if (sampleSize === 0) {
    return { bias: prior, sampleSize, effectiveWeight: 0 };
  }
  const mean = samples.reduce((sum, value) => sum + value, 0) / sampleSize;
  const effectiveWeight = sampleSize / (sampleSize + Math.max(strength, 1));
  return {
    bias: prior + (mean - prior) * effectiveWeight,
    sampleSize,
    effectiveWeight,
  };
}

export interface SizeChartRowLike {
  readonly label: string;
  readonly measurements: Readonly<Record<string, number>>;
}

export interface SizeMatchOptions {
  readonly body: Readonly<Record<string, number>>;
  readonly rows: readonly SizeChartRowLike[];
  readonly keys: readonly string[];
  readonly idealMargins: Readonly<Record<string, number>>;
  readonly tolerance: number;
}

export interface SizeComparison {
  readonly key: string;
  readonly body: number;
  readonly garment: number;
  readonly margin: number;
  readonly score: number;
}

export interface SizeMatch {
  readonly label: string;
  readonly score: number;
  readonly comparisons: readonly SizeComparison[];
  readonly missing: readonly string[];
}

/**
 * 将尺码表逐行与身体尺寸比较，按各尺寸余量偏离理想值的程度取平均分，选出最佳尺码。
 */
export function bestSizeMatch(options: SizeMatchOptions): SizeMatch | undefined {
  const missing = options.keys.filter((key) => options.body[key] === undefined);
  let best: SizeMatch | undefined;

  for (const row of options.rows) {
    const comparisons: SizeComparison[] = [];
    for (const key of options.keys) {
      const body = options.body[key];
      const garment = row.measurements[key];
      if (body === undefined || garment === undefined) {
        continue;
      }
      const margin = garment - body;
      comparisons.push({
        key,
        body,
        garment,
        margin,
        score: marginScore(margin, {
          ideal: options.idealMargins[key] ?? 0,
          tolerance: options.tolerance,
        }),
      });
    }
    if (comparisons.length === 0) {
      continue;
    }
    const score = comparisons.reduce((sum, item) => sum + item.score, 0) / comparisons.length;
    if (!best || score > best.score) {
      best = { label: row.label, score, comparisons, missing };
    }
  }

  return best;
}
