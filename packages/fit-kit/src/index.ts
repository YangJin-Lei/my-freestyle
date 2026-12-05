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
