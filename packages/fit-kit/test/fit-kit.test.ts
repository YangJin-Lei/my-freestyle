import { describe, expect, it } from "vitest";
import { bestSizeMatch, clamp01, marginScore, shrinkBias } from "../src/index";

describe("clamp01", () => {
  it("限制在 0 到 1 之间", () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(0.5)).toBe(0.5);
    expect(clamp01(Number.NaN)).toBe(0);
  });
});

describe("marginScore", () => {
  it("理想值得满分", () => {
    expect(marginScore(10, { ideal: 10, tolerance: 2 })).toBe(1);
  });

  it("超出容差得零分", () => {
    expect(marginScore(13, { ideal: 10, tolerance: 2 })).toBe(0);
  });
});

describe("shrinkBias", () => {
  it("无样本时返回先验", () => {
    expect(shrinkBias([], 0.5)).toEqual({ bias: 0.5, sampleSize: 0, effectiveWeight: 0 });
  });

  it("样本越多越接近样本均值", () => {
    const few = shrinkBias([1], 0, 4);
    const many = shrinkBias([1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 0, 4);
    expect(few.bias).toBeLessThan(1);
    expect(many.bias).toBeGreaterThan(few.bias);
    expect(many.bias).toBeLessThanOrEqual(1);
  });
});

describe("bestSizeMatch", () => {
  const rows = [
    { label: "M", measurements: { chestCm: 100, waistCm: 84 } },
    { label: "L", measurements: { chestCm: 104, waistCm: 88 } },
  ];
  const options = {
    rows,
    keys: ["chestCm", "waistCm"],
    idealMargins: { chestCm: 4, waistCm: 2 },
    tolerance: 5,
  };

  it("选出余量最接近理想的尺码", () => {
    const match = bestSizeMatch({ ...options, body: { chestCm: 96, waistCm: 82 } });
    expect(match?.label).toBe("M");
    expect(match?.score).toBe(1);
    expect(match?.comparisons).toHaveLength(2);
  });

  it("报告缺失的身体尺寸", () => {
    const match = bestSizeMatch({ ...options, body: { chestCm: 96 } });
    expect(match?.missing).toEqual(["waistCm"]);
    expect(match?.comparisons).toHaveLength(1);
  });

  it("没有可比尺寸时返回 undefined", () => {
    expect(bestSizeMatch({ ...options, body: { heightCm: 175 } })).toBeUndefined();
  });
});
