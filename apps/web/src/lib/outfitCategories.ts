export const OUTFIT_CATEGORIES = [
  { id: "hair", label: "发型" },
  { id: "top", label: "上衣" },
  { id: "pants", label: "裤装" },
  { id: "outerwear", label: "外套" },
  { id: "shoes", label: "鞋" },
  { id: "bag", label: "包" },
  { id: "glasses", label: "眼镜" },
  { id: "necklace", label: "项链" },
] as const;

export type OutfitCategoryId = (typeof OUTFIT_CATEGORIES)[number]["id"];

export const OUTFIT_CATEGORY_LABEL = new Map<string, string>(
  OUTFIT_CATEGORIES.map((category) => [category.id, category.label]),
);

export const OUTFIT_CATEGORY_ORDER = new Map<string, number>(
  OUTFIT_CATEGORIES.map((category, index) => [category.id, index]),
);
