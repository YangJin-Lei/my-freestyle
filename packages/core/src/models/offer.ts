import { z } from "zod";

export const ImageRef = z.object({
  id: z.string().min(1),
  kind: z.enum(["product", "reference", "user_photo"]).default("product"),
  role: z.literal("visual_guide").optional(),
  uri: z.string().min(1),
});
export type ImageRef = z.infer<typeof ImageRef>;

export const Money = z.object({
  amount: z.number().nonnegative(),
  currency: z.string().length(3),
});
export type Money = z.infer<typeof Money>;

export const SizeChartRow = z.object({
  label: z.string().min(1),
  measurements: z.record(z.string(), z.number().positive()),
});
export type SizeChartRow = z.infer<typeof SizeChartRow>;

export const SizeChart = z.object({
  unit: z.literal("cm"),
  rows: z.array(SizeChartRow).min(1),
  note: z.string().optional(),
});
export type SizeChart = z.infer<typeof SizeChart>;

export const Product = z.object({
  kind: z.literal("product"),
  id: z.string().min(1),
  category: z.string().min(1),
  title: z.string().min(1),
  brand: z.string().optional(),
  shop: z.string().optional(),
  price: Money.optional(),
  sizeChart: SizeChart.optional(),
  images: z.array(ImageRef).default([]),
  attributes: z.record(z.string(), z.unknown()).default({}),
  raw: z.unknown().optional(),
});
export type Product = z.infer<typeof Product>;

export const Service = z.object({
  kind: z.literal("service"),
  id: z.string().min(1),
  category: z.string().min(1),
  title: z.string().min(1),
  provider: z.string().optional(),
  price: Money.optional(),
  durationMinutes: z.number().int().positive().optional(),
  maintenanceDays: z.number().int().positive().optional(),
  images: z.array(ImageRef).default([]),
  attributes: z.record(z.string(), z.unknown()).default({}),
  raw: z.unknown().optional(),
});
export type Service = z.infer<typeof Service>;

export const Offer = z.discriminatedUnion("kind", [Product, Service]);
export type Offer = z.infer<typeof Offer>;
