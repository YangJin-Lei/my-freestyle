import { HeadFaceDomain, z } from "@freestyle/sdk";

export const CoreFaceShape = HeadFaceDomain.shape.faceShape.unwrap();
export type CoreFaceShape = z.infer<typeof CoreFaceShape>;

export const HairFaceShape = z.enum(["oval", "round", "square", "heart", "long", "diamond"]);
export type HairFaceShape = z.infer<typeof HairFaceShape>;

export const HairDensity = z.enum(["sparse", "medium", "thick"]);
export type HairDensity = z.infer<typeof HairDensity>;

export const HairTexture = z.enum(["fine_soft", "normal", "coarse_hard", "curly"]);
export type HairTexture = z.infer<typeof HairTexture>;

export const HairlineType = z.enum(["normal", "high", "low", "receding_m"]);
export type HairlineType = z.infer<typeof HairlineType>;

export const CrownHeight = z.enum(["flat", "normal", "high"]);
export type CrownHeight = z.infer<typeof CrownHeight>;

export const HairLength = z.enum(["short", "medium", "long"]);
export type HairLength = z.infer<typeof HairLength>;

export const BangsType = z.enum(["none", "air", "curtain", "french", "side", "blunt", "choppy"]);
export type BangsType = z.infer<typeof BangsType>;

export const HairLayering = z.enum(["none", "low", "medium", "high"]);
export type HairLayering = z.infer<typeof HairLayering>;

export const HairVolume = z.enum(["sleek", "natural", "voluminous"]);
export type HairVolume = z.infer<typeof HairVolume>;

export const MaintenanceDifficulty = z.enum(["low", "medium", "high"]);
export type MaintenanceDifficulty = z.infer<typeof MaintenanceDifficulty>;

export const HairAttributes = z.object({
  length: HairLength.optional(),
  hasBangs: z.boolean().optional(),
  bangsType: BangsType.optional(),
  layering: HairLayering.optional(),
  volume: HairVolume.optional(),
  maintenanceDifficulty: MaintenanceDifficulty.optional(),
  styleFamily: z.string().min(1).optional(),
  cheekboneCoverage: z.boolean().optional(),
  crownLift: z.boolean().optional(),
  chinLevelBlunt: z.boolean().optional(),
});
export type HairAttributes = z.infer<typeof HairAttributes>;

/**
 * 适配扩展后的 head_face 档案模型：
 * 严格兼容 @freestyle/core 中 HeadFaceDomain（faceShape, headCircumferenceCm），
 * 并以可选字段承接发量、发质、发际线、颅顶高度及菱形脸扩展。
 */
export const HairHeadFaceProfile = HeadFaceDomain.extend({
  faceShape: HairFaceShape.optional(),
  hairDensity: HairDensity.optional(),
  hairTexture: HairTexture.optional(),
  hairline: HairlineType.optional(),
  crownHeight: CrownHeight.optional(),
});
export type HairHeadFaceProfile = z.infer<typeof HairHeadFaceProfile>;

export type HeadFaceFieldKey = keyof HairHeadFaceProfile;

export interface HeadFaceFieldMeta {
  readonly key: HeadFaceFieldKey;
  readonly label: string;
  readonly weight: number;
  readonly inCoreSchema: boolean;
}

export const HEAD_FACE_FIELDS: readonly HeadFaceFieldMeta[] = [
  { key: "faceShape", label: "脸型", weight: 0.35, inCoreSchema: true },
  { key: "hairDensity", label: "发量", weight: 0.2, inCoreSchema: false },
  { key: "hairTexture", label: "发质", weight: 0.18, inCoreSchema: false },
  { key: "hairline", label: "发际线", weight: 0.12, inCoreSchema: false },
  { key: "crownHeight", label: "颅顶高度", weight: 0.1, inCoreSchema: false },
  { key: "headCircumferenceCm", label: "头围", weight: 0.05, inCoreSchema: true },
] as const;

export const requiredDomains = ["head_face"] as const;

export interface ParsedHeadFace {
  readonly profile: HairHeadFaceProfile;
  readonly presentFields: readonly HeadFaceFieldKey[];
  readonly missingFields: readonly HeadFaceFieldKey[];
  readonly invalidFields: readonly string[];
  readonly completeness: number;
}

const HEAD_CIRCUMFERENCE_SCHEMA = z.number().positive();

const HEAD_FACE_VALIDATORS: Record<HeadFaceFieldKey, z.ZodTypeAny> = {
  faceShape: HairFaceShape,
  headCircumferenceCm: HEAD_CIRCUMFERENCE_SCHEMA,
  hairDensity: HairDensity,
  hairTexture: HairTexture,
  hairline: HairlineType,
  crownHeight: CrownHeight,
};

/**
 * 逐字段安全解析 head_face，确保缺失或单个非法字段不会导致整个评估抛异常。
 */
export function parseHeadFaceProfile(raw: unknown): ParsedHeadFace {
  const source =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const profile: Record<string, unknown> = {};
  const presentFields: HeadFaceFieldKey[] = [];
  const missingFields: HeadFaceFieldKey[] = [];
  const invalidFields: string[] = [];
  let completeness = 0;

  for (const field of HEAD_FACE_FIELDS) {
    const rawValue = source[field.key];
    if (rawValue === undefined || rawValue === null || rawValue === "") {
      missingFields.push(field.key);
      continue;
    }
    const parsed = HEAD_FACE_VALIDATORS[field.key].safeParse(rawValue);
    if (!parsed.success) {
      missingFields.push(field.key);
      invalidFields.push(field.key);
      continue;
    }
    profile[field.key] = parsed.data;
    presentFields.push(field.key);
    completeness += field.weight;
  }

  return {
    profile: profile as HairHeadFaceProfile,
    presentFields,
    missingFields,
    invalidFields,
    completeness: Number(Math.min(1, completeness).toFixed(3)),
  };
}

export interface ParsedHairAttributes {
  readonly attributes: HairAttributes;
  readonly presentKeys: readonly string[];
  readonly missingKeys: readonly string[];
  readonly completeness: number;
}

const ATTRIBUTE_VALIDATORS: Record<keyof HairAttributes, z.ZodTypeAny> = {
  length: HairLength,
  hasBangs: z.boolean(),
  bangsType: BangsType,
  layering: HairLayering,
  volume: HairVolume,
  maintenanceDifficulty: MaintenanceDifficulty,
  styleFamily: z.string().min(1),
  cheekboneCoverage: z.boolean(),
  crownLift: z.boolean(),
  chinLevelBlunt: z.boolean(),
};

const CORE_ATTRIBUTE_KEYS = [
  "length",
  "bangs",
  "layering",
  "volume",
  "maintenanceDifficulty",
] as const;

export function parseHairAttributes(raw: unknown): ParsedHairAttributes {
  const source =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const attributes: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(ATTRIBUTE_VALIDATORS)) {
    const value = source[key];
    if (value === undefined || value === null) {
      continue;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) {
      attributes[key] = parsed.data;
    }
  }

  const typed = attributes as HairAttributes;
  const resolvedBangsType =
    typed.bangsType ?? (typed.hasBangs === false ? ("none" as const) : undefined);
  const resolvedHasBangs =
    typed.hasBangs ?? (resolvedBangsType !== undefined ? resolvedBangsType !== "none" : undefined);

  const normalized: HairAttributes = {
    ...typed,
    ...(resolvedHasBangs !== undefined ? { hasBangs: resolvedHasBangs } : {}),
    ...(resolvedBangsType !== undefined ? { bangsType: resolvedBangsType } : {}),
  };

  const hasMap: Record<(typeof CORE_ATTRIBUTE_KEYS)[number], boolean> = {
    length: normalized.length !== undefined,
    bangs: normalized.hasBangs !== undefined || normalized.bangsType !== undefined,
    layering: normalized.layering !== undefined,
    volume: normalized.volume !== undefined,
    maintenanceDifficulty: normalized.maintenanceDifficulty !== undefined,
  };

  const presentKeys = CORE_ATTRIBUTE_KEYS.filter((key) => hasMap[key]);
  const missingKeys = CORE_ATTRIBUTE_KEYS.filter((key) => !hasMap[key]);

  return {
    attributes: normalized,
    presentKeys,
    missingKeys,
    completeness: Number((presentKeys.length / CORE_ATTRIBUTE_KEYS.length).toFixed(3)),
  };
}
