import { z } from "zod";

export const ProfileDomainId = z.enum(["body", "foot", "head_face", "hand_wrist"]);
export type ProfileDomainId = z.infer<typeof ProfileDomainId>;

export const BodyDomain = z.object({
  heightCm: z.number().positive(),
  weightKg: z.number().positive(),
  chestCm: z.number().positive().optional(),
  waistCm: z.number().positive().optional(),
  hipCm: z.number().positive().optional(),
  shoulderWidthCm: z.number().positive().optional(),
});
export type BodyDomain = z.infer<typeof BodyDomain>;

export const FootDomain = z.object({
  lengthMm: z.number().positive(),
  widthMm: z.number().positive().optional(),
  instepMm: z.number().positive().optional(),
});
export type FootDomain = z.infer<typeof FootDomain>;

export const FaceShape = z.enum(["oval", "round", "square", "heart", "long", "diamond"]);
export type FaceShape = z.infer<typeof FaceShape>;

export const HairDensity = z.enum(["sparse", "medium", "thick"]);
export type HairDensity = z.infer<typeof HairDensity>;

export const HairTexture = z.enum(["fine_soft", "normal", "coarse_hard", "curly"]);
export type HairTexture = z.infer<typeof HairTexture>;

export const HairlineType = z.enum(["normal", "high", "low", "receding_m"]);
export type HairlineType = z.infer<typeof HairlineType>;

export const CrownHeight = z.enum(["flat", "normal", "high"]);
export type CrownHeight = z.infer<typeof CrownHeight>;

export const HeadFaceDomain = z.object({
  faceShape: FaceShape.optional(),
  headCircumferenceCm: z.number().positive().optional(),
  hairDensity: HairDensity.optional(),
  hairTexture: HairTexture.optional(),
  hairline: HairlineType.optional(),
  crownHeight: CrownHeight.optional(),
});
export type HeadFaceDomain = z.infer<typeof HeadFaceDomain>;

export const HandWristDomain = z.object({
  handLengthMm: z.number().positive().optional(),
  wristMm: z.number().positive().optional(),
});
export type HandWristDomain = z.infer<typeof HandWristDomain>;

export const ProfileView = z.object({
  body: BodyDomain.optional(),
  foot: FootDomain.optional(),
  head_face: HeadFaceDomain.optional(),
  hand_wrist: HandWristDomain.optional(),
});
export type ProfileView = z.infer<typeof ProfileView>;

export const ProfileGetInput = z.object({
  domains: z.array(ProfileDomainId).min(1).optional(),
});
export type ProfileGetInput = z.infer<typeof ProfileGetInput>;

export const ProfileUpdateInput = z.object({
  domain: ProfileDomainId,
  data: z.unknown(),
});
export type ProfileUpdateInput = z.infer<typeof ProfileUpdateInput>;
