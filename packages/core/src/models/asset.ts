import { z } from "zod";

export const AssetInfo = z.object({
  id: z.string().min(1),
  mime: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().min(1),
  createdAt: z.string().min(1),
  url: z.string().min(1),
});
export type AssetInfo = z.infer<typeof AssetInfo>;
