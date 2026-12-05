import { z } from "@freestyle/sdk";

export const FootwearAttributes = z.object({
  last: z.enum(["standard", "wide", "narrow"]).optional(),
  material: z.string().optional(),
});
export type FootwearAttributes = z.infer<typeof FootwearAttributes>;

export const requiredDomains = ["foot"] as const;
