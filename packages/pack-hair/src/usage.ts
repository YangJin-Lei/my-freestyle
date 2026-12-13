import type { UsageModel } from "@freestyle/sdk";
import { parseHairAttributes } from "./contracts";

/**
 * 估算单次发型服务的有效维持周期或可造型天数：
 * 优先采用服务声明的 maintenanceDays，否则依据长度与刘海维护周期估算。
 */
export const usage: UsageModel = {
  estimateUses: (_ctx, offer, history) => {
    const { attributes } = parseHairAttributes(offer.attributes);
    const matchingHistory = history.purchases.filter(
      (record) => record.category === "hair" && record.offerId === offer.id,
    ).length;

    if (offer.kind === "service" && offer.maintenanceDays !== undefined) {
      return {
        uses: offer.maintenanceDays,
        confidence: matchingHistory > 0 ? 0.75 : 0.6,
        basis: `依据服务建议维护周期 ${offer.maintenanceDays} 天估算单次发型保持天数`,
      };
    }

    if (attributes.length || attributes.hasBangs !== undefined) {
      let days = 45;
      if (attributes.length === "short") {
        days = 30;
      } else if (attributes.length === "long") {
        days = 65;
      }
      if (attributes.hasBangs && attributes.bangsType !== "curtain") {
        days = Math.min(days, 28);
      }
      return {
        uses: days,
        confidence: 0.45,
        basis: `依据发型长度与刘海类型估算单次剪裁约可维持 ${days} 天`,
      };
    }

    return {
      uses: 0,
      confidence: 0,
      basis: "缺少发型周期与属性信息，无法估算维持天数",
    };
  },
};
