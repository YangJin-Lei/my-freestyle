import type {
  HairAttributes,
  HairDensity,
  HairFaceShape,
  HairHeadFaceProfile,
  HairlineType,
  HairTexture,
} from "./contracts";

export interface RuleSignal {
  readonly code: string;
  readonly category: "bonus" | "risk" | "tip";
  readonly delta: number;
  readonly message: string;
  readonly dimension: string;
}

export interface RuleEvaluation {
  readonly delta: number;
  readonly bonuses: readonly RuleSignal[];
  readonly risks: readonly RuleSignal[];
  readonly tips: readonly RuleSignal[];
}

export const FACE_SHAPE_LABEL: Record<HairFaceShape, string> = {
  oval: "鹅蛋脸",
  round: "圆脸",
  square: "方脸",
  heart: "心形脸",
  long: "长脸",
  diamond: "菱形脸",
};

function hasCheekboneFraming(attr: HairAttributes): boolean {
  if (attr.cheekboneCoverage !== undefined) {
    return attr.cheekboneCoverage;
  }
  return attr.bangsType === "curtain" || attr.bangsType === "french" || attr.bangsType === "side";
}

function isChinLevelBlunt(attr: HairAttributes): boolean {
  if (attr.chinLevelBlunt !== undefined) {
    return attr.chinLevelBlunt;
  }
  return attr.length === "short" && attr.layering === "none";
}

function hasCrownSupport(attr: HairAttributes): boolean {
  return attr.crownLift === true || attr.volume === "voluminous";
}

function bonus(code: string, dimension: string, delta: number, message: string): RuleSignal {
  return { code, category: "bonus", dimension, delta, message };
}

function risk(code: string, dimension: string, delta: number, message: string): RuleSignal {
  return { code, category: "risk", dimension, delta, message };
}

function tip(code: string, dimension: string, message: string): RuleSignal {
  return { code, category: "tip", dimension, delta: 0, message };
}

function evaluateOval(attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [
    bonus(
      "hair.face.oval_versatile",
      "faceShape",
      0.12,
      "鹅蛋脸轮廓均衡，对短/中/长发整体包容度高",
    ),
  ];
  if (attr.bangsType === "blunt" && attr.volume === "sleek") {
    signals.push(
      risk(
        "hair.face.oval_heavy_blunt",
        "faceShape",
        -0.06,
        "贴顺厚重齐刘海容易遮盖鹅蛋脸原本的立体比例",
      ),
      tip(
        "hair.tip.oval_lighten",
        "faceShape",
        "鹅蛋脸建议保留适度发根蓬松度与轻薄刘海，突出面部留白平衡",
      ),
    );
  } else if (attr.volume === "natural" || attr.volume === "voluminous") {
    signals.push(
      bonus("hair.face.oval_balance", "faceShape", 0.04, "自然或微蓬松轮廓能顺滑承接鹅蛋脸线条"),
    );
  }
  return signals;
}

function evaluateRound(attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (hasCrownSupport(attr)) {
    signals.push(
      bonus(
        "hair.face.round_crown_lift",
        "faceShape",
        0.12,
        "顶部蓬松/高颅顶设计可纵向拉长圆脸视觉比例",
      ),
    );
  }
  if (hasCheekboneFraming(attr) || attr.bangsType === "air") {
    signals.push(
      bonus(
        "hair.face.round_cheek_framing",
        "faceShape",
        0.08,
        "八字/法式/侧分或轻盈空气刘海有助于收窄两侧面颊宽度",
      ),
    );
  }
  if (
    (attr.length === "medium" || attr.length === "long") &&
    (attr.layering === "medium" || attr.layering === "high")
  ) {
    signals.push(
      bonus(
        "hair.face.round_vertical_layers",
        "faceShape",
        0.06,
        "中长发配合中高层次可形成纵向延伸线条，弱化圆润感",
      ),
    );
  }

  let needsTip = false;
  if (attr.bangsType === "blunt") {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.round_blunt_bangs",
        "faceShape",
        -0.18,
        "厚重齐刘海会压缩上庭纵深并强调面颊横向宽度，圆脸易显脸大",
      ),
    );
  }
  if (isChinLevelBlunt(attr)) {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.round_chin_blunt",
        "faceShape",
        -0.2,
        "齐下巴无层次一刀切会在下颌面颊处横向截断，放大圆脸轮廓",
      ),
    );
  }
  if (attr.volume === "sleek" && !hasCheekboneFraming(attr)) {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.round_sleek_flat",
        "faceShape",
        -0.14,
        "无侧边修饰的贴顺造型会贴合头皮，缺少纵向拉伸感",
      ),
    );
  }
  if (needsTip) {
    signals.push(
      tip(
        "hair.tip.round_elongate",
        "faceShape",
        "圆脸建议提升发根蓬松度并搭配八字或侧分长刘海，避免齐刘海与齐下巴一刀切",
      ),
    );
  }
  return signals;
}

function evaluateSquare(attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (hasCheekboneFraming(attr)) {
    signals.push(
      bonus(
        "hair.face.square_jaw_framing",
        "faceShape",
        0.14,
        "保留鬓角/八字或法式刘海线条，有效柔化颧骨与下颌角折角",
      ),
    );
  }
  if (
    (attr.length === "medium" || attr.length === "long") &&
    (attr.layering === "medium" || attr.layering === "high")
  ) {
    signals.push(
      bonus(
        "hair.face.square_soft_layers",
        "faceShape",
        0.1,
        "过肩中长层次线条避开下颌角水平线，柔化硬朗下轮廓",
      ),
    );
  }

  let needsTip = false;
  if (isChinLevelBlunt(attr)) {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.square_chin_blunt",
        "faceShape",
        -0.24,
        "齐下巴一刀切发尾正好落在下颌角位置，会显著放大方脸宽感",
      ),
    );
  } else if (attr.length === "short" && attr.layering === "low" && !hasCheekboneFraming(attr)) {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.square_short_exposed",
        "faceShape",
        -0.14,
        "短发低层次且缺乏鬓角遮挡时，下颌角线条容易直接暴露",
      ),
    );
  }
  if (attr.bangsType === "blunt") {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.square_blunt_bangs",
        "faceShape",
        -0.14,
        "平直厚重齐刘海会与方形下颌形成上下平行线，加重方感",
      ),
    );
  }
  if (attr.hasBangs === false && attr.volume === "sleek" && !hasCheekboneFraming(attr)) {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.square_sleek_no_bangs",
        "faceShape",
        -0.12,
        "贴顺全露额造型缺乏两侧阴影修饰，对方脸轮廓不够友好",
      ),
    );
  }
  if (needsTip) {
    signals.push(
      tip(
        "hair.tip.square_sideburns",
        "faceShape",
        "方脸建议保留鬓角修饰并搭配八字/法式层次，避免齐下巴一刀切与厚重齐刘海",
      ),
    );
  }
  return signals;
}

function evaluateLong(attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (attr.hasBangs && attr.bangsType !== "none") {
    signals.push(
      bonus(
        "hair.face.long_bangs_balance",
        "faceShape",
        0.14,
        "刘海可缩短额头纵深，有效中和长脸的上下长度比例",
      ),
    );
  }
  if (
    (attr.length === "short" || attr.length === "medium") &&
    (attr.volume === "natural" || attr.volume === "voluminous")
  ) {
    signals.push(
      bonus(
        "hair.face.long_side_width",
        "faceShape",
        0.08,
        "中短发配合两侧微蓬松感可增加横向丰盈度，平衡长脸比例",
      ),
    );
  }

  let needsTip = false;
  if (attr.length === "long" && attr.hasBangs === false && attr.volume === "sleek") {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.long_sleek_vertical",
        "faceShape",
        -0.26,
        "无刘海贴顺长直发会强化纵向直线条，使长脸更显修长",
      ),
    );
  } else if (attr.hasBangs === false && hasCrownSupport(attr)) {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.long_high_crown_no_bangs",
        "faceShape",
        -0.15,
        "无刘海同时垫高颅顶会拉长上庭比例，加剧长脸感",
      ),
    );
  }
  if (needsTip) {
    signals.push(
      tip(
        "hair.tip.long_add_bangs",
        "faceShape",
        "长脸建议搭配空气/法式刘海修饰额头，适当增加面颊两侧蓬松度，避免贴头皮无刘海长直发",
      ),
    );
  }
  return signals;
}

function evaluateHeart(attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (
    attr.bangsType === "air" ||
    attr.bangsType === "curtain" ||
    attr.bangsType === "french" ||
    attr.bangsType === "side"
  ) {
    signals.push(
      bonus(
        "hair.face.heart_temple_soften",
        "faceShape",
        0.1,
        "轻薄空气或八字/法式刘海可收窄额角视觉宽度，柔和上宽下窄比例",
      ),
    );
  }
  if (
    (attr.length === "medium" || attr.length === "short") &&
    (attr.layering === "low" || attr.layering === "medium")
  ) {
    signals.push(
      bonus(
        "hair.face.heart_chin_fullness",
        "faceShape",
        0.08,
        "下颌至锁骨区保留层次纹理可丰盈偏窄下巴，实现上下平衡",
      ),
    );
  }

  let needsTip = false;
  if (attr.hasBangs === false && attr.volume === "voluminous" && attr.length === "long") {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.heart_top_heavy",
        "faceShape",
        -0.14,
        "头顶与太阳穴位置过度蓬松会放大上额宽度，衬得下巴更尖",
      ),
    );
  }
  if (attr.bangsType === "blunt") {
    needsTip = true;
    signals.push(
      risk("hair.face.heart_blunt_bangs", "faceShape", -0.12, "齐刘海容易强调上半张脸的横向轮廓"),
    );
  }
  if (needsTip) {
    signals.push(
      tip(
        "hair.tip.heart_balance",
        "faceShape",
        "心形脸建议用轻盈碎发/八字刘海修饰额角，发尾保留自然外翻或微卷以增加下颌量感",
      ),
    );
  }
  return signals;
}

function evaluateDiamond(attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (hasCheekboneFraming(attr)) {
    signals.push(
      bonus(
        "hair.face.diamond_cheekbone_cover",
        "faceShape",
        0.14,
        "八字/法式或侧分长刘海可柔和较高颧骨，修饰太阳穴凹陷感",
      ),
    );
  }
  if (
    (attr.length === "medium" || attr.length === "long") &&
    (attr.volume === "natural" || attr.volume === "voluminous")
  ) {
    signals.push(
      bonus(
        "hair.face.diamond_soft_volume",
        "faceShape",
        0.08,
        "中长自然蓬松廓形可填补额角与下颌留白，均衡菱形脸线条",
      ),
    );
  }

  let needsTip = false;
  if (attr.hasBangs === false && attr.volume === "sleek") {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.diamond_exposed_cheekbone",
        "faceShape",
        -0.2,
        "贴顺无刘海造型会完全暴露高颧骨与较窄额角，线条偏生硬",
      ),
    );
  }
  if (attr.bangsType === "choppy") {
    needsTip = true;
    signals.push(
      risk(
        "hair.face.diamond_choppy_bangs",
        "faceShape",
        -0.14,
        "过短刘海容易放大太阳穴与颧骨落差",
      ),
    );
  }
  if (needsTip) {
    signals.push(
      tip(
        "hair.tip.diamond_framing",
        "faceShape",
        "菱形脸建议保留颧骨处长刘海修饰外扩轮廓，并适度提升太阳穴与发尾蓬松度",
      ),
    );
  }
  return signals;
}

const FACE_EVALUATORS: Record<HairFaceShape, (attr: HairAttributes) => RuleSignal[]> = {
  oval: evaluateOval,
  round: evaluateRound,
  square: evaluateSquare,
  long: evaluateLong,
  heart: evaluateHeart,
  diamond: evaluateDiamond,
};

function evaluateDensity(density: HairDensity, attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (density === "sparse") {
    if (attr.layering === "high") {
      signals.push(
        risk(
          "hair.density.sparse_high_layer",
          "hairDensity",
          -0.18,
          "发量偏少搭配高层次大幅打薄，发尾易显单薄稀疏",
        ),
        tip(
          "hair.tip.sparse_density",
          "hairDensity",
          "发量少建议降低层次落差，选择低层次或发尾微厚剪裁配合发根蓬松",
        ),
      );
    }
    if (attr.length === "long" && attr.volume === "sleek") {
      signals.push(
        risk(
          "hair.density.sparse_long_sleek",
          "hairDensity",
          -0.14,
          "长发自身重力配合贴顺造型容易压塌发根，显发量少且露头皮",
        ),
      );
    }
    if (attr.bangsType === "blunt") {
      signals.push(
        risk(
          "hair.density.sparse_blunt_bangs",
          "hairDensity",
          -0.1,
          "厚重齐刘海会占用大量前区发量，导致头顶和两侧更显稀疏",
        ),
      );
    }
    if ((attr.length === "short" || attr.length === "medium") && attr.volume === "voluminous") {
      signals.push(
        bonus(
          "hair.density.sparse_voluminous",
          "hairDensity",
          0.1,
          "中短长度搭配高蓬松纹理可显著放大视觉发量",
        ),
      );
    }
  } else if (density === "thick") {
    if (attr.layering === "none" && attr.volume === "voluminous") {
      signals.push(
        risk(
          "hair.density.thick_bulky",
          "hairDensity",
          -0.16,
          "发量多却采用无层次高蓬松设计，容易出现头大炸毛的厚重感",
        ),
        tip(
          "hair.tip.thick_layer",
          "hairDensity",
          "发量偏多建议加入中/高层次内部去量，减少下摆堆积",
        ),
      );
    }
    if (attr.layering === "medium" || attr.layering === "high") {
      signals.push(
        bonus(
          "hair.density.thick_layered",
          "hairDensity",
          0.1,
          "中高层次剪裁能有效减轻厚重发量并提升呼吸感",
        ),
      );
    }
  } else if (attr.volume !== undefined) {
    signals.push(
      bonus("hair.density.medium_fit", "hairDensity", 0.05, "适中发量对当前廓形与层次支撑稳定"),
    );
  }
  return signals;
}

function evaluateTexture(texture: HairTexture, attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (texture === "fine_soft") {
    if (attr.volume === "sleek" || (attr.length === "long" && !hasCrownSupport(attr))) {
      signals.push(
        risk(
          "hair.texture.fine_soft_flat",
          "hairTexture",
          -0.16,
          "细软塌发质支撑力弱，贴顺或过长款式极易贴头皮",
        ),
        tip(
          "hair.tip.fine_soft_lift",
          "hairTexture",
          "细软塌建议搭配摩根烫/发根蓬松或控制长度在锁骨上下以防塌陷",
        ),
      );
    }
    if (attr.maintenanceDifficulty === "high") {
      signals.push(
        risk(
          "hair.texture.fine_soft_hold",
          "hairTexture",
          -0.1,
          "细软发质定型持久度较弱，高难度造型日常易快速走形",
        ),
      );
    }
    if (
      hasCrownSupport(attr) ||
      ((attr.length === "short" || attr.length === "medium") && attr.layering === "medium")
    ) {
      signals.push(
        bonus(
          "hair.texture.fine_soft_support",
          "hairTexture",
          0.08,
          "轻盈蓬松或锁骨中层次结构有助于细软发质维持空气感",
        ),
      );
    }
  } else if (texture === "coarse_hard") {
    if (attr.length === "short" && attr.layering === "none") {
      signals.push(
        risk(
          "hair.texture.coarse_short_flare",
          "hairTexture",
          -0.15,
          "粗硬发质若做无层次短发，发尾容易向外翘起不服帖",
        ),
        tip(
          "hair.tip.coarse_soften",
          "hairTexture",
          "粗硬发质建议保留一定长度借重力垂坠，或做内部柔化去量",
        ),
      );
    }
    if (attr.bangsType === "air") {
      signals.push(
        risk(
          "hair.texture.coarse_air_bangs",
          "hairTexture",
          -0.08,
          "粗硬发丝留薄空气刘海较难自然垂顺，需要每日夹板打理",
        ),
      );
    }
    if (
      (attr.length === "medium" || attr.length === "long") &&
      (attr.layering === "medium" || attr.layering === "high")
    ) {
      signals.push(
        bonus(
          "hair.texture.coarse_drape",
          "hairTexture",
          0.08,
          "中长发层次结构可充分利用粗硬发质线条感并保持垂顺",
        ),
      );
    }
  } else if (texture === "curly") {
    if (attr.bangsType === "air" || attr.bangsType === "blunt") {
      signals.push(
        risk(
          "hair.texture.curly_bangs_frizz",
          "hairTexture",
          -0.16,
          "自然卷留齐刘海或空气刘海容易受潮回卷毛躁，打理门槛高",
        ),
        tip(
          "hair.tip.curly_bangs",
          "hairTexture",
          "自然卷建议顺应卷度改用八字或侧分长刘海，避免薄齐刘海",
        ),
      );
    }
    if (attr.length === "short" && attr.layering === "none") {
      signals.push(
        risk(
          "hair.texture.curly_short_expand",
          "hairTexture",
          -0.12,
          "自然卷无层次短发容易横向膨胀",
        ),
      );
    }
    if ((attr.layering === "medium" || attr.layering === "high") && attr.volume !== "sleek") {
      signals.push(
        bonus(
          "hair.texture.curly_flow",
          "hairTexture",
          0.08,
          "顺应卷度的中高层次剪裁能突出自然纹理感",
        ),
      );
    }
  } else {
    signals.push(
      bonus("hair.texture.normal_stable", "hairTexture", 0.04, "正常发质垂顺度与塑形能力均衡"),
    );
  }
  return signals;
}

function evaluateHairline(hairline: HairlineType, attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (hairline === "high" || hairline === "receding_m") {
    if (attr.hasBangs && attr.bangsType !== "none") {
      signals.push(
        bonus(
          "hair.hairline.covered",
          "hairline",
          0.1,
          "刘海或额角碎发设计能自然遮盖偏高/M型发际线",
        ),
      );
    } else if (attr.hasBangs === false && attr.volume === "sleek") {
      signals.push(
        risk(
          "hair.hairline.exposed",
          "hairline",
          -0.16,
          "全露额贴顺发型会直接暴露高发际线或 M 型额角",
        ),
        tip(
          "hair.tip.high_hairline",
          "hairline",
          "发际线偏高或呈 M 型建议保留轻盈法式/八字刘海或胎毛碎发修饰额角",
        ),
      );
    }
  } else if (hairline === "low") {
    if (attr.bangsType === "blunt") {
      signals.push(
        risk(
          "hair.hairline.low_blunt",
          "hairline",
          -0.14,
          "低发际线搭配厚重齐刘海会进一步压缩额头留白",
        ),
        tip(
          "hair.tip.low_hairline",
          "hairline",
          "低发际线建议选择露额或中分八字刘海，舒展上庭比例",
        ),
      );
    } else if (
      attr.hasBangs === false ||
      attr.bangsType === "curtain" ||
      attr.bangsType === "side"
    ) {
      signals.push(
        bonus(
          "hair.hairline.low_open",
          "hairline",
          0.08,
          "露额或八字中分设计能拉长低发际线视觉比例",
        ),
      );
    }
  }
  return signals;
}

function evaluateCrownAndHead(profile: HairHeadFaceProfile, attr: HairAttributes): RuleSignal[] {
  const signals: RuleSignal[] = [];
  if (profile.crownHeight === "flat") {
    if (attr.volume === "sleek") {
      signals.push(
        risk(
          "hair.crown.flat_sleek",
          "crownHeight",
          -0.16,
          "低颅顶搭配贴头皮直发会显得头脸比例失衡，易显脸大",
        ),
        tip(
          "hair.tip.flat_crown",
          "crownHeight",
          "低颅顶建议采用顶部垫高层次或发根蓬松烫，避免头顶贴平",
        ),
      );
    } else if (hasCrownSupport(attr)) {
      signals.push(
        bonus(
          "hair.crown.flat_lifted",
          "crownHeight",
          0.12,
          "顶部蓬松设计可有效垫高颅顶，改善头包脸比例",
        ),
      );
    }
  } else if (profile.crownHeight === "high") {
    if (profile.faceShape === "long" && hasCrownSupport(attr)) {
      signals.push(
        risk(
          "hair.crown.high_on_long",
          "crownHeight",
          -0.08,
          "高颅顶叠加高蓬松顶区会拉高纵向视觉中心",
        ),
      );
    } else if (attr.volume === "natural") {
      signals.push(
        bonus(
          "hair.crown.high_natural",
          "crownHeight",
          0.05,
          "高颅顶配合自然服帖顶区，比例协调耐看",
        ),
      );
    }
  }

  if (profile.headCircumferenceCm !== undefined) {
    if (
      profile.headCircumferenceCm >= 58 &&
      attr.volume === "voluminous" &&
      attr.length === "short"
    ) {
      signals.push(
        risk(
          "hair.head.large_voluminous_short",
          "headCircumferenceCm",
          -0.12,
          "头围偏大时过度蓬松短发容易放大头部整体体量感",
        ),
        tip(
          "hair.tip.large_head",
          "headCircumferenceCm",
          "头围偏大建议减少横向外扩蓬松，用纵向垂顺线条收拢轮廓",
        ),
      );
    } else if (profile.headCircumferenceCm <= 54 && attr.volume === "voluminous") {
      signals.push(
        bonus(
          "hair.head.small_volume",
          "headCircumferenceCm",
          0.05,
          "小头围搭配适度蓬松廓形更显头身协调",
        ),
      );
    }
  }

  if (attr.maintenanceDifficulty === "high") {
    signals.push(
      tip(
        "hair.tip.maintenance_high",
        "maintenanceDifficulty",
        "该发型日常打理难度较高，需预留吹风定型或造型产品打理时间",
      ),
    );
  } else if (attr.maintenanceDifficulty === "low") {
    signals.push(
      bonus(
        "hair.maintenance.low_effort",
        "maintenanceDifficulty",
        0.04,
        "日常打理门槛低，洗吹后易于维持基本造型",
      ),
    );
  }

  return signals;
}

export function evaluateDeterministicRules(
  profile: HairHeadFaceProfile,
  attr: HairAttributes,
): RuleEvaluation {
  const signals: RuleSignal[] = [];

  if (profile.faceShape) {
    signals.push(...FACE_EVALUATORS[profile.faceShape](attr));
  }
  if (profile.hairDensity) {
    signals.push(...evaluateDensity(profile.hairDensity, attr));
  }
  if (profile.hairTexture) {
    signals.push(...evaluateTexture(profile.hairTexture, attr));
  }
  if (profile.hairline) {
    signals.push(...evaluateHairline(profile.hairline, attr));
  }
  signals.push(...evaluateCrownAndHead(profile, attr));

  const bonuses = signals.filter((item) => item.category === "bonus");
  const risks = signals.filter((item) => item.category === "risk");
  const tips = signals.filter((item) => item.category === "tip");
  const delta = signals.reduce((sum, item) => sum + item.delta, 0);

  return { delta, bonuses, risks, tips };
}
