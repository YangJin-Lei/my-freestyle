import { type Ctx, FitResult, type Offer, PackManifest, type ProfileView } from "@freestyle/sdk";
import { describe, expect, it } from "vitest";
import hairPack, {
  evaluateHairFit,
  HAIR_FEEDBACK_OPTIONS,
  HairAttributes,
  type HairHeadFaceProfile,
} from "../src/index";

const noopCtx: Ctx = {
  call: async () => {
    throw new Error("history_unavailable");
  },
  emit: () => undefined,
  now: () => new Date("2026-12-13T00:00:00Z"),
};

function makeHairService(
  id: string,
  title: string,
  attributes: Record<string, unknown>,
  extra: Partial<Extract<Offer, { kind: "service" }>> = {},
): Offer {
  return {
    kind: "service",
    id,
    category: "hair",
    title,
    provider: "示例造型室",
    durationMinutes: 60,
    maintenanceDays: 45,
    images: [],
    attributes,
    ...extra,
  };
}

function fullProfile(overrides: Partial<HairHeadFaceProfile> = {}): {
  head_face: HairHeadFaceProfile;
} {
  return {
    head_face: {
      faceShape: "oval",
      headCircumferenceCm: 56,
      hairDensity: "medium",
      hairTexture: "normal",
      hairline: "normal",
      crownHeight: "normal",
      ...overrides,
    },
  };
}

describe("pack-hair 契约与词汇注册", () => {
  it("符合 definePack 与 PackManifest 契约并声明 head_face 依赖", () => {
    const manifest = PackManifest.parse(hairPack.manifest);
    expect(manifest.id).toBe("hair");
    expect(manifest.requires.domains).toEqual(["head_face"]);
    expect(hairPack.pack.id).toBe("hair");
    expect(hairPack.pack.requiredDomains).toEqual(["head_face"]);
    expect(hairPack.pack.feedback.id).toBe("hair_fit");
    expect(hairPack.pack.feedback.options).toEqual(HAIR_FEEDBACK_OPTIONS);
    expect(hairPack.pack.feedback.bias("合适")).toBe(0);
    expect(hairPack.pack.feedback.bias("显脸大")).toBeLessThan(0);
    expect(hairPack.pack.feedback.bias("贴头皮")).toBeLessThan(0);
  });

  it("attributeSchema 能正确校验结构化发型属性", () => {
    const parsed = HairAttributes.parse({
      length: "medium",
      hasBangs: true,
      bangsType: "curtain",
      layering: "medium",
      volume: "voluminous",
      maintenanceDifficulty: "low",
    });
    expect(parsed.length).toBe("medium");
    expect(parsed.bangsType).toBe("curtain");
  });

  it("usage 模型依据维护周期与属性估算保持天数", async () => {
    const serviceOffer = makeHairService("svc-1", "法式锁骨发", {
      length: "medium",
      hasBangs: true,
      bangsType: "french",
    });
    const serviceEstimate = await hairPack.pack.usage.estimateUses(noopCtx, serviceOffer, {
      purchases: [],
      feedback: [],
    });
    expect(serviceEstimate.uses).toBe(45);
    expect(serviceEstimate.confidence).toBeGreaterThan(0.5);

    const productOffer: Offer = {
      kind: "product",
      id: "wig-1",
      category: "hair",
      title: "轻薄短发假发片",
      images: [],
      attributes: { length: "short", hasBangs: true, bangsType: "air" },
    };
    const productEstimate = await hairPack.pack.usage.estimateUses(noopCtx, productOffer, {
      purchases: [],
      feedback: [],
    });
    expect(productEstimate.uses).toBe(28);
  });
});

describe("5 种常见脸型 + 菱形脸确定性匹配矩阵", () => {
  it("鹅蛋脸（oval）：整体适配高，厚重贴顺齐刘海有轻度提示", () => {
    const versatileOffer = makeHairService("oval-good", "自然中长微卷", {
      length: "medium",
      hasBangs: false,
      layering: "medium",
      volume: "natural",
      maintenanceDifficulty: "low",
    });
    const heavyOffer = makeHairService("oval-heavy", "贴顺厚齐刘海直发", {
      length: "long",
      hasBangs: true,
      bangsType: "blunt",
      layering: "none",
      volume: "sleek",
      maintenanceDifficulty: "medium",
    });

    const good = evaluateHairFit({
      subject: fullProfile({ faceShape: "oval" }),
      offer: versatileOffer,
    });
    const heavy = evaluateHairFit({
      subject: fullProfile({ faceShape: "oval" }),
      offer: heavyOffer,
    });

    expect(good.score).toBeGreaterThan(0.75);
    expect(good.pick?.value).toBe("recommended");
    expect(good.score).toBeGreaterThan(heavy.score);
    expect(heavy.reasons.some((r) => r.code === "hair.face.oval_heavy_blunt")).toBe(true);
  });

  it("圆脸（round）：高颅顶八字中长发显著优于齐刘海齐下巴一刀切", () => {
    const flattering = makeHairService("round-good", "高颅顶八字刘海锁骨发", {
      length: "medium",
      hasBangs: true,
      bangsType: "curtain",
      layering: "medium",
      volume: "voluminous",
      crownLift: true,
      maintenanceDifficulty: "low",
    });
    const risky = makeHairService("round-bad", "齐刘海齐下巴一刀切", {
      length: "short",
      hasBangs: true,
      bangsType: "blunt",
      layering: "none",
      volume: "sleek",
      chinLevelBlunt: true,
      maintenanceDifficulty: "medium",
    });

    const good = evaluateHairFit({
      subject: fullProfile({ faceShape: "round" }),
      offer: flattering,
    });
    const bad = evaluateHairFit({ subject: fullProfile({ faceShape: "round" }), offer: risky });

    expect(good.score).toBeGreaterThan(0.8);
    expect(bad.score).toBeLessThan(0.35);
    expect(bad.pick?.value).toBe("not_recommended");
    expect(bad.reasons.some((r) => r.code === "hair.face.round_blunt_bangs")).toBe(true);
    expect(bad.reasons.some((r) => r.code === "hair.face.round_chin_blunt")).toBe(true);
  });

  it("方脸（square）：保留鬓角修饰优于齐下巴一刀切并输出针对性建议", () => {
    const framing = makeHairService("square-good", "法式刘海修饰中长层次", {
      length: "medium",
      hasBangs: true,
      bangsType: "french",
      layering: "medium",
      volume: "natural",
      cheekboneCoverage: true,
      maintenanceDifficulty: "low",
    });
    const bluntChin = makeHairService("square-bad", "齐下巴一刀切短发", {
      length: "short",
      hasBangs: false,
      layering: "none",
      volume: "sleek",
      chinLevelBlunt: true,
      cheekboneCoverage: false,
      maintenanceDifficulty: "medium",
    });

    const good = evaluateHairFit({ subject: fullProfile({ faceShape: "square" }), offer: framing });
    const bad = evaluateHairFit({
      subject: fullProfile({ faceShape: "square" }),
      offer: bluntChin,
    });

    expect(good.score).toBeGreaterThan(0.8);
    expect(good.reasons.some((r) => r.code === "hair.face.square_jaw_framing")).toBe(true);
    expect(bad.score).toBeLessThan(0.4);
    expect(bad.reasons.some((r) => r.code === "hair.face.square_chin_blunt")).toBe(true);
    const tip = bad.reasons.find((r) => r.code === "hair.tip.square_sideburns");
    expect(tip?.message).toContain("方脸建议保留鬓角修饰");
    expect(tip?.message).toContain("避免齐下巴一刀切");
  });

  it("长脸（long）：空气刘海蓬松中发优于无刘海贴顺长直发", () => {
    const balanced = makeHairService("long-good", "空气刘海蓬松锁骨发", {
      length: "medium",
      hasBangs: true,
      bangsType: "air",
      layering: "medium",
      volume: "voluminous",
      maintenanceDifficulty: "medium",
    });
    const elongated = makeHairService("long-bad", "无刘海黑长直", {
      length: "long",
      hasBangs: false,
      layering: "low",
      volume: "sleek",
      maintenanceDifficulty: "low",
    });

    const good = evaluateHairFit({ subject: fullProfile({ faceShape: "long" }), offer: balanced });
    const bad = evaluateHairFit({ subject: fullProfile({ faceShape: "long" }), offer: elongated });

    expect(good.score).toBeGreaterThan(0.75);
    expect(bad.score).toBeLessThan(0.5);
    expect(bad.reasons.some((r) => r.code === "hair.face.long_sleek_vertical")).toBe(true);
  });

  it("心形脸（heart）：轻盈刘海+下颌丰盈感优于顶部过宽无刘海长发", () => {
    const balanced = makeHairService("heart-good", "八字刘海齐肩微卷", {
      length: "medium",
      hasBangs: true,
      bangsType: "curtain",
      layering: "low",
      volume: "natural",
      maintenanceDifficulty: "low",
    });
    const topHeavy = makeHairService("heart-bad", "大蓬松露额长发", {
      length: "long",
      hasBangs: false,
      layering: "medium",
      volume: "voluminous",
      maintenanceDifficulty: "medium",
    });

    const good = evaluateHairFit({ subject: fullProfile({ faceShape: "heart" }), offer: balanced });
    const bad = evaluateHairFit({ subject: fullProfile({ faceShape: "heart" }), offer: topHeavy });

    expect(good.score).toBeGreaterThan(bad.score);
    expect(bad.reasons.some((r) => r.code === "hair.face.heart_top_heavy")).toBe(true);
  });

  it("菱形脸（diamond 扩展）：八字刘海修饰颧骨优于无刘海贴顺露颧骨造型", () => {
    const framing = makeHairService("diamond-good", "八字刘海柔化轮廓发", {
      length: "medium",
      hasBangs: true,
      bangsType: "curtain",
      layering: "medium",
      volume: "voluminous",
      maintenanceDifficulty: "low",
    });
    const exposed = makeHairService("diamond-bad", "全露额贴顺直发", {
      length: "medium",
      hasBangs: false,
      layering: "low",
      volume: "sleek",
      maintenanceDifficulty: "low",
    });

    const good = evaluateHairFit({
      subject: fullProfile({ faceShape: "diamond" }),
      offer: framing,
    });
    const bad = evaluateHairFit({ subject: fullProfile({ faceShape: "diamond" }), offer: exposed });

    expect(good.score).toBeGreaterThan(0.75);
    expect(bad.reasons.some((r) => r.code === "hair.face.diamond_exposed_cheekbone")).toBe(true);
  });
});

describe("发量、发质、发际线与颅顶风险告警", () => {
  it("发量少 + 高层次打薄触发显发量少风险告警", () => {
    const highLayerOffer = makeHairService("sparse-risk", "日系高层次碎发", {
      length: "long",
      hasBangs: true,
      bangsType: "blunt",
      layering: "high",
      volume: "sleek",
      maintenanceDifficulty: "medium",
    });

    const result = evaluateHairFit({
      subject: fullProfile({ faceShape: "oval", hairDensity: "sparse" }),
      offer: highLayerOffer,
    });

    expect(result.reasons.some((r) => r.code === "hair.density.sparse_high_layer")).toBe(true);
    expect(result.reasons.some((r) => r.code === "hair.density.sparse_long_sleek")).toBe(true);
    expect(result.reasons.some((r) => r.code === "hair.density.sparse_blunt_bangs")).toBe(true);
    expect(result.score).toBeLessThan(0.45);
  });

  it("细软塌 + 贴顺造型触发贴头皮风险告警，蓬松短中发则获加分", () => {
    const sleekOffer = makeHairService("fine-bad", "垂顺长直发", {
      length: "long",
      hasBangs: false,
      layering: "low",
      volume: "sleek",
      maintenanceDifficulty: "high",
    });
    const liftedOffer = makeHairService("fine-good", "发根蓬松锁骨发", {
      length: "medium",
      hasBangs: true,
      bangsType: "air",
      layering: "medium",
      volume: "voluminous",
      crownLift: true,
      maintenanceDifficulty: "low",
    });

    const subject = fullProfile({
      faceShape: "oval",
      hairTexture: "fine_soft",
      crownHeight: "flat",
    });

    const bad = evaluateHairFit({ subject, offer: sleekOffer });
    const good = evaluateHairFit({ subject, offer: liftedOffer });

    expect(bad.reasons.some((r) => r.code === "hair.texture.fine_soft_flat")).toBe(true);
    expect(bad.reasons.some((r) => r.code === "hair.crown.flat_sleek")).toBe(true);
    expect(good.reasons.some((r) => r.code === "hair.texture.fine_soft_support")).toBe(true);
    expect(good.score).toBeGreaterThan(bad.score + 0.4);
  });

  it("自然卷与高发际线风险告警准确输出", () => {
    const offer = makeHairService("curly-high", "贴顺无刘海或薄齐刘海", {
      length: "short",
      hasBangs: true,
      bangsType: "air",
      layering: "none",
      volume: "sleek",
      maintenanceDifficulty: "high",
    });

    const curlyResult = evaluateHairFit({
      subject: fullProfile({ faceShape: "oval", hairTexture: "curly" }),
      offer,
    });
    expect(curlyResult.reasons.some((r) => r.code === "hair.texture.curly_bangs_frizz")).toBe(true);
    expect(curlyResult.reasons.some((r) => r.code === "hair.texture.curly_short_expand")).toBe(
      true,
    );

    const recedingExposed = evaluateHairFit({
      subject: fullProfile({ faceShape: "oval", hairline: "receding_m" }),
      offer: makeHairService("exposed", "露额背头", {
        length: "short",
        hasBangs: false,
        layering: "low",
        volume: "sleek",
        maintenanceDifficulty: "medium",
      }),
    });
    expect(recedingExposed.reasons.some((r) => r.code === "hair.hairline.exposed")).toBe(true);
  });
});

describe("历史同类发型反馈降权与契约集成", () => {
  const offer = makeHairService(
    "hair-bob-1",
    "法式波波头短发",
    {
      length: "short",
      hasBangs: true,
      bangsType: "french",
      layering: "medium",
      volume: "natural",
      styleFamily: "french_bob",
      maintenanceDifficulty: "low",
    },
    { provider: "A店造型" },
  );

  it("同款式或同类发型存在「显脸大」「贴头皮」负反馈时显著降权并给出针对性建议", () => {
    const subject = fullProfile({ faceShape: "oval" });
    const baseline = evaluateHairFit({ subject, offer });

    const penalized = evaluateHairFit({
      subject,
      offer,
      history: {
        purchases: [
          {
            id: "p-1",
            offerId: "other-bob-offer",
            category: "hair",
            title: "日系波波头",
            brand: "B店造型",
            sizeLabel: "french_bob",
            purchasedAt: "2026-10-01T00:00:00Z",
            source: "manual",
          },
        ],
        feedback: [
          {
            id: "f-1",
            purchaseId: "p-1",
            category: "hair",
            offerId: "other-bob-offer",
            feedback: "显脸大",
            recordedAt: "2026-10-02T00:00:00Z",
          },
          {
            id: "f-2",
            purchaseId: "p-1",
            category: "hair",
            offerId: "hair-bob-1",
            feedback: "贴头皮",
            recordedAt: "2026-10-10T00:00:00Z",
          },
        ],
      },
    });

    expect(penalized.score).toBeLessThan(baseline.score - 0.15);
    expect(penalized.sampleSize).toBe(2);
    expect(penalized.reasons.some((r) => r.code === "hair.history_negative_penalty")).toBe(true);
    expect(penalized.reasons.some((r) => r.message.includes("针对历史「显脸大」反馈"))).toBe(true);
  });

  it("非同类发型或其它品类的历史反馈不会误伤当前评估", () => {
    const subject = fullProfile({ faceShape: "oval" });
    const baseline = evaluateHairFit({ subject, offer });

    const withUnrelated = evaluateHairFit({
      subject,
      offer,
      history: {
        purchases: [
          {
            id: "p-unrelated",
            offerId: "long-perm-99",
            category: "hair",
            title: "大波浪长发",
            brand: "其他店",
            purchasedAt: "2026-10-01T00:00:00Z",
            source: "manual",
          },
        ],
        feedback: [
          {
            id: "f-unrelated",
            purchaseId: "p-unrelated",
            category: "hair",
            offerId: "long-perm-99",
            feedback: "难打理",
            recordedAt: "2026-10-02T00:00:00Z",
          },
        ],
      },
    });

    expect(withUnrelated.score).toBe(baseline.score);
    expect(withUnrelated.sampleSize).toBe(0);
  });

  it("通过 FitRuleSet.evaluate 调用 ctx.call('history.list') 并支持容错降级", async () => {
    const subject: ProfileView = {
      head_face: { faceShape: "round", headCircumferenceCm: 56 },
    };

    const ctxWithHistory: Ctx = {
      ...noopCtx,
      call: async (capabilityId) => {
        if (capabilityId === "history.list") {
          return {
            purchases: [],
            feedback: [
              {
                id: "fb-exact",
                purchaseId: "pur-1",
                category: "hair",
                offerId: offer.id,
                feedback: "合适",
                recordedAt: "2026-11-01T00:00:00Z",
              },
            ],
          };
        }
        return undefined;
      },
    };

    const withHistory = await hairPack.pack.fit.evaluate(ctxWithHistory, subject, offer);
    const withoutHistory = await hairPack.pack.fit.evaluate(noopCtx, subject, offer);

    expect(FitResult.parse(withHistory)).toBeTruthy();
    expect(withHistory.score).toBeGreaterThan(withoutHistory.score);
    expect(withHistory.confidence).toBeGreaterThan(withoutHistory.confidence);
    expect(withHistory.reasons.some((r) => r.code === "hair.history_positive_boost")).toBe(true);
  });
});

describe("head_face 空档案与部分缺失优雅降级", () => {
  const sampleOffer = makeHairService("std-1", "八字刘海锁骨发", {
    length: "medium",
    hasBangs: true,
    bangsType: "curtain",
    layering: "medium",
    volume: "natural",
    maintenanceDifficulty: "low",
  });

  it("head_face 完全为空时不抛异常并完整列出所有缺失字段及置信度影响", () => {
    const emptySubject: ProfileView = {};
    const result = evaluateHairFit({ subject: emptySubject, offer: sampleOffer });

    expect(() => FitResult.parse(result)).not.toThrow();
    expect(result.confidence).toBeLessThanOrEqual(0.2);
    expect(result.pick?.value).toBe("uncertain");

    const degraded = result.reasons.find((r) => r.code === "hair.profile_empty_degraded");
    expect(degraded).toBeDefined();
    const detail = degraded?.detail as {
      missingFields: string[];
      confidenceImpact: number;
    };
    expect(detail.missingFields).toEqual([
      "faceShape",
      "hairDensity",
      "hairTexture",
      "hairline",
      "crownHeight",
      "headCircumferenceCm",
    ]);
    expect(detail.confidenceImpact).toBe(-0.75);
  });

  it("仅填写核心 HeadFaceDomain 字段时正常评估脸型并清晰报告缺失扩展字段对置信度的影响", () => {
    const coreOnlySubject: ProfileView = {
      head_face: {
        faceShape: "square",
        headCircumferenceCm: 56,
      },
    };
    const fullSubject = fullProfile({ faceShape: "square", headCircumferenceCm: 56 });

    const partialResult = evaluateHairFit({ subject: coreOnlySubject, offer: sampleOffer });
    const fullResult = evaluateHairFit({ subject: fullSubject, offer: sampleOffer });

    expect(partialResult.confidence).toBeLessThan(fullResult.confidence);
    expect(partialResult.reasons.some((r) => r.code === "hair.face.square_jaw_framing")).toBe(true);

    const degraded = partialResult.reasons.find((r) => r.code === "hair.profile_partial_degraded");
    expect(degraded).toBeDefined();
    expect(degraded?.message).toContain("发量");
    expect(degraded?.message).toContain("发质");
    expect(degraded?.message).toContain("发际线");
    expect(degraded?.message).toContain("颅顶高度");
    const detail = degraded?.detail as { missingFields: string[]; confidenceImpact: number };
    expect(detail.missingFields).toEqual(["hairDensity", "hairTexture", "hairline", "crownHeight"]);
    expect(detail.confidenceImpact).toBe(-0.45);
  });

  it("遇到非法枚举或缺失发型属性时优雅降级不抛运行时异常", () => {
    const dirtySubject = {
      head_face: {
        faceShape: "triangle_invalid",
        headCircumferenceCm: -10,
        hairDensity: "sparse",
      },
    };
    const incompleteOffer = makeHairService("dirty-offer", "未知属性发型", {
      length: "ultra_long_invalid",
    });

    const result = evaluateHairFit({ subject: dirtySubject, offer: incompleteOffer });
    expect(() => FitResult.parse(result)).not.toThrow();

    const degraded = result.reasons.find((r) => r.code === "hair.profile_partial_degraded");
    const detail = degraded?.detail as { invalidFields: string[] };
    expect(detail.invalidFields).toEqual(["faceShape", "headCircumferenceCm"]);
    expect(result.reasons.some((r) => r.code === "hair.attributes_partial")).toBe(true);
  });
});
