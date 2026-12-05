export const OUTFIT_CATEGORIES = [
  { id: "hair", label: "发型" },
  { id: "top", label: "上衣" },
  { id: "dress", label: "连衣裙" },
  { id: "outerwear", label: "外套" },
  { id: "pants", label: "裤装" },
  { id: "belt", label: "腰带" },
  { id: "shoes", label: "鞋" },
  { id: "bag", label: "包" },
  { id: "glasses", label: "眼镜" },
  { id: "sunglasses", label: "墨镜" },
  { id: "necklace", label: "项链" },
  { id: "earrings", label: "耳环" },
  { id: "bracelet", label: "手链" },
  { id: "ring", label: "戒指" },
  { id: "watch", label: "手表" },
  { id: "hat", label: "帽子" },
  { id: "scarf", label: "围巾" },
  { id: "accessory", label: "其他配饰" },
] as const;

export type OutfitCategoryId = (typeof OUTFIT_CATEGORIES)[number]["id"];

export const OUTFIT_CATEGORY_LABEL = new Map<string, string>(
  OUTFIT_CATEGORIES.map((category) => [category.id, category.label]),
);

export const OUTFIT_CATEGORY_ORDER = new Map<string, number>(
  OUTFIT_CATEGORIES.map((category, index) => [category.id, index]),
);
