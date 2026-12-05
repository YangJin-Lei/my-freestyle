import { bestSizeMatch } from "@freestyle/fit-kit";
import type { FitResult, FitRuleSet } from "@freestyle/sdk";

const KEYS = ["chestCm", "waistCm", "hipCm", "shoulderWidthCm"] as const;
const IDEAL_MARGINS = { chestCm: 4, waistCm: 2, hipCm: 4, shoulderWidthCm: 0.5 };
const TOLERANCE_CM = 5;

const LABELS: Record<string, string> = {
  chestCm: "胸围",
  waistCm: "腰围",
  hipCm: "臀围",
  shoulderWidthCm: "肩宽",
};

function missingReason(code: string, message: string): FitResult {
  return { score: 0, confidence: 0, reasons: [{ code, message }] };
}

export const fit: FitRuleSet = {
  evaluate: (_ctx, subject, offer) => {
    if (!subject.body) {
      return missingReason("apparel.body_missing", "请先填写身高、体重等身体数据");
    }
    if (offer.kind !== "product" || !offer.sizeChart) {
      return missingReason(
        "apparel.size_chart_missing",
        "该商品没有可用的尺码表，暂时无法给出尺码建议",
      );
    }

    const body: Record<string, number> = {};
    for (const key of KEYS) {
      const value = subject.body[key];
      if (value !== undefined) {
        body[key] = value;
      }
    }

    const match = bestSizeMatch({
      body,
      rows: offer.sizeChart.rows,
      keys: [...KEYS],
      idealMargins: IDEAL_MARGINS,
      tolerance: TOLERANCE_CM,
    });
    if (!match) {
      return missingReason(
        "apparel.measurement_missing",
        "请补充胸围、腰围、臀围或肩宽中的至少一项，以便与尺码表比对",
      );
    }

    const reasons: FitResult["reasons"] = [
      {
        code: "apparel.size_match",
        message: `建议 ${match.label} 码，基于 ${match.comparisons.length} 项尺寸余量`,
        detail: match.comparisons,
      },
    ];
    if (match.missing.length > 0) {
      reasons.push({
        code: "apparel.measurement_partial",
        message: `未填写${match.missing.map((key) => LABELS[key] ?? key).join("、")}，结论仅参考已填写的尺寸`,
        detail: { missing: match.missing },
      });
    }

    return {
      score: match.score,
      confidence: Math.min(0.9, 0.3 + 0.15 * match.comparisons.length),
      pick: { kind: "size", label: match.label, value: match.label },
      reasons,
    };
  },
};
