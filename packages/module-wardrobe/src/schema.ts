import { SizeChartRow, z } from "@freestyle/sdk";

export const WardrobeMeasurements = z.object({
  lengthCm: z.number().positive().optional(),
  chestCm: z.number().positive().optional(),
  shoulderWidthCm: z.number().positive().optional(),
  sleeveLengthCm: z.number().positive().optional(),
  waistCm: z.number().positive().optional(),
  hipCm: z.number().positive().optional(),
  sizeLabel: z.string().min(1).optional(),
  sizeChart: z.array(SizeChartRow).optional(),
  extra: z.record(z.string(), z.number().positive()).optional(),
});
export type WardrobeMeasurements = z.infer<typeof WardrobeMeasurements>;

export const WardrobeProportion = z.object({
  widthRatio: z.number().positive().optional(),
  heightRatio: z.number().positive().optional(),
  anchorX: z.number().min(0).max(1).optional(),
  anchorY: z.number().min(0).max(1).optional(),
  aspectRatio: z.number().positive().optional(),
  metrics: z.record(z.string(), z.number()).optional(),
  notes: z.string().optional(),
});
export type WardrobeProportion = z.infer<typeof WardrobeProportion>;

export const WardrobeItem = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  title: z.string().min(1),
  brand: z.string().optional(),
  sourceUrl: z.string().url().optional(),
  assetId: z.string().min(1).optional(),
  measurements: WardrobeMeasurements,
  proportion: WardrobeProportion.optional(),
  tags: z.array(z.string().min(1)),
  notes: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type WardrobeItem = z.infer<typeof WardrobeItem>;

export const WardrobeItemsListInput = z
  .object({
    category: z.string().min(1).optional(),
    query: z.string().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .optional();
export type WardrobeItemsListInput = z.infer<typeof WardrobeItemsListInput>;

export const WardrobeItemsListOutput = z.object({
  items: z.array(WardrobeItem),
});
export type WardrobeItemsListOutput = z.infer<typeof WardrobeItemsListOutput>;

export const WardrobeItemUpsertInput = z.object({
  id: z.string().min(1).optional(),
  category: z.string().trim().min(1),
  title: z.string().trim().min(1),
  brand: z.string().trim().min(1).optional(),
  sourceUrl: z.string().url().optional(),
  assetId: z.string().min(1).optional(),
  measurements: WardrobeMeasurements.default({}),
  proportion: WardrobeProportion.optional(),
  tags: z.array(z.string().trim().min(1)).default([]),
  notes: z.string().optional(),
});
export type WardrobeItemUpsertInput = z.infer<typeof WardrobeItemUpsertInput>;

export const WardrobeDeleteInput = z.object({
  id: z.string().min(1),
});
export type WardrobeDeleteInput = z.infer<typeof WardrobeDeleteInput>;

export const WardrobeDeleteOutput = z.object({
  id: z.string().min(1),
  deleted: z.boolean(),
});
export type WardrobeDeleteOutput = z.infer<typeof WardrobeDeleteOutput>;

export const CalibrationPoint = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type CalibrationPoint = z.infer<typeof CalibrationPoint>;

export const WardrobeCalibration = z.object({
  personHeightCm: z.number().positive().optional(),
  shoulderWidthCm: z.number().positive().optional(),
  topAnchor: CalibrationPoint.optional(),
  bottomAnchor: CalibrationPoint.optional(),
  shoulderLeft: CalibrationPoint.optional(),
  shoulderRight: CalibrationPoint.optional(),
  waistAnchor: CalibrationPoint.optional(),
  hipAnchor: CalibrationPoint.optional(),
  pixelsPerCm: z.number().positive().optional(),
  scale: z.number().positive().optional(),
});
export type WardrobeCalibration = z.infer<typeof WardrobeCalibration>;

export const WardrobeLayer = z.object({
  id: z.string().min(1).optional(),
  itemId: z.string().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  widthRatio: z.number().positive().max(2).optional(),
  heightRatio: z.number().positive().max(2).optional(),
  scale: z.number().positive().max(5).optional(),
  rotationDeg: z.number().min(-360).max(360).optional(),
  zIndex: z.number().int().optional(),
  visible: z.boolean().optional(),
});
export type WardrobeLayer = z.infer<typeof WardrobeLayer>;

export const WardrobeScene = z.enum(["outfit", "apparel", "hair", "mirror"]);
export type WardrobeScene = z.infer<typeof WardrobeScene>;

export const WardrobeOutfit = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scene: WardrobeScene,
  personAssetId: z.string().min(1).optional(),
  calibration: WardrobeCalibration.optional(),
  layers: z.array(WardrobeLayer),
  compositeAssetId: z.string().min(1).optional(),
  previewAssetId: z.string().min(1).optional(),
  itemIds: z.array(z.string().min(1)),
  notes: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type WardrobeOutfit = z.infer<typeof WardrobeOutfit>;

export const WardrobeOutfitsListInput = z
  .object({
    scene: WardrobeScene.optional(),
    query: z.string().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .optional();
export type WardrobeOutfitsListInput = z.infer<typeof WardrobeOutfitsListInput>;

export const WardrobeOutfitsListOutput = z.object({
  outfits: z.array(WardrobeOutfit),
});
export type WardrobeOutfitsListOutput = z.infer<typeof WardrobeOutfitsListOutput>;

export const WardrobeOutfitUpsertInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1),
  scene: WardrobeScene.default("outfit"),
  personAssetId: z.string().min(1).optional(),
  calibration: WardrobeCalibration.optional(),
  layers: z.array(WardrobeLayer).default([]),
  compositeAssetId: z.string().min(1).optional(),
  previewAssetId: z.string().min(1).optional(),
  itemIds: z.array(z.string().min(1)).optional(),
  notes: z.string().optional(),
});
export type WardrobeOutfitUpsertInput = z.infer<typeof WardrobeOutfitUpsertInput>;
