import { bestSizeMatch } from "@freestyle/fit-kit";
import type { FitResult, FitRuleSet } from "@freestyle/sdk";

const KEYS = ["lengthCm", "widthCm", "instepCm"] as const;
const IDEAL_MARGINS = { lengthCm: 1, widthCm: 0.3, instepCm: 0.2 };
const TOLERANCE_CM = 0.8;
const MM_PER_CM = 10;

const LABELS: Record<string, string> = {
  lengthCm: "脚长",
  widthCm: "脚宽",
  instepCm: "脚背",
};

function missingReason(code: string, message: string): FitResult {
  return { score: 0, confidence: 0, reasons: [{ code, message }] };
}

export const fit: FitRuleSet = {
  evaluate: (_ctx, subject, offer) => {
    if (!subject.foot) {
      return missingReason("footwear.foot_missing", "请先填写脚长等足部数据");
    }
    if (offer.kind !== "product" || !offer.sizeChart) {
      return missingReason(
        "footwear.size_chart_missing",
        "该商品没有可用的尺码表，暂时无法给出尺码建议",
      );
    }

    const foot = subject.foot;
    const body: Record<string, number> = { lengthCm: foot.lengthMm / MM_PER_CM };
    if (foot.widthMm !== undefined) {
      body.widthCm = foot.widthMm / MM_PER_CM;
    }
    if (foot.instepMm !== undefined) {
      body.instepCm = foot.instepMm / MM_PER_CM;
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
        "footwear.measurement_missing",
        "请确认尺码表包含脚长（cm）列，以便与足部数据比对",
      );
    }

    const reasons: FitResult["reasons"] = [
      {
        code: "footwear.size_match",
        message: `建议 ${match.label}，基于 ${match.comparisons.length} 项尺寸余量`,
        detail: match.comparisons,
      },
    ];
    if (match.missing.length > 0) {
      reasons.push({
        code: "footwear.measurement_partial",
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
