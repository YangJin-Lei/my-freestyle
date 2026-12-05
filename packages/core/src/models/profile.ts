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

export const HeadFaceDomain = z.object({
  faceShape: z.enum(["oval", "round", "square", "heart", "long"]).optional(),
  headCircumferenceCm: z.number().positive().optional(),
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
