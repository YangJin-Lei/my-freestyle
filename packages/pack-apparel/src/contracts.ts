import { z } from "@freestyle/sdk";

export const ApparelAttributes = z.object({
  fit: z.enum(["slim", "regular", "oversized"]).optional(),
  fabric: z.string().optional(),
  stretch: z.boolean().optional(),
});
export type ApparelAttributes = z.infer<typeof ApparelAttributes>;

export const requiredDomains = ["body"] as const;
