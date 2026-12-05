import type { Product, SizeChart } from "@freestyle/sdk";

export type Season = "spring" | "summer" | "autumn" | "winter";
export type Occasion = "daily" | "work" | "date" | "sport" | "party";
export type Style = "casual" | "minimal" | "formal" | "street" | "sport";
export type Slot = "top" | "bottom" | "outerwear" | "shoes" | "accessory";

export interface CatalogItem {
  readonly offer: Product;
  readonly slot: Slot;
  readonly seasons: readonly Season[];
  readonly occasions: readonly Occasion[];
  readonly styles: readonly Style[];
}

function chart(
  rows: ReadonlyArray<{ label: string; measurements: Record<string, number> }>,
): SizeChart {
  return {
    unit: "cm",
    rows: rows.map((row) => ({ label: row.label, measurements: row.measurements })),
  };
}

const TOPS = chart([
  { label: "S", measurements: { chestCm: 100, waistCm: 92, hipCm: 98, shoulderWidthCm: 42 } },
  { label: "M", measurements: { chestCm: 104, waistCm: 96, hipCm: 102, shoulderWidthCm: 44 } },
  { label: "L", measurements: { chestCm: 108, waistCm: 100, hipCm: 106, shoulderWidthCm: 45.5 } },
  { label: "XL", measurements: { chestCm: 112, waistCm: 104, hipCm: 110, shoulderWidthCm: 47 } },
]);

const BOTTOMS = chart([
  { label: "S", measurements: { waistCm: 76, hipCm: 96, lengthCm: 100 } },
  { label: "M", measurements: { waistCm: 80, hipCm: 100, lengthCm: 102 } },
  { label: "L", measurements: { waistCm: 84, hipCm: 104, lengthCm: 104 } },
  { label: "XL", measurements: { waistCm: 88, hipCm: 108, lengthCm: 106 } },
]);

const SHOES = chart([
  { label: "40", measurements: { lengthCm: 25.0, widthCm: 9.6 } },
  { label: "41", measurements: { lengthCm: 25.8, widthCm: 9.8 } },
  { label: "42", measurements: { lengthCm: 26.6, widthCm: 10.0 } },
  { label: "43", measurements: { lengthCm: 27.4, widthCm: 10.2 } },
]);

function product(
  offer: Omit<Product, "kind" | "images" | "attributes"> & {
    attributes?: Record<string, unknown>;
  },
): Product {
  return {
    kind: "product",
    images: [],
    attributes: offer.attributes ?? {},
    ...offer,
  };
}

export const CATALOG_ITEMS: readonly CatalogItem[] = [
  {
    slot: "top",
    seasons: ["spring", "summer", "autumn"],
    occasions: ["daily", "sport"],
    styles: ["casual", "minimal"],
    offer: product({
      id: "cat-tee-white",
      category: "apparel",
      title: "白色棉质圆领 T 恤",
      brand: "基础工坊",
      price: { amount: 129, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "white", fit: "regular" },
    }),
  },
  {
    slot: "top",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["work", "daily", "date"],
    styles: ["minimal", "formal"],
    offer: product({
      id: "cat-shirt-oxford",
      category: "apparel",
      title: "宽松 Oxford 衬衫",
      brand: "日常制衣",
      price: { amount: 299, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "blue", fit: "regular" },
    }),
  },
  {
    slot: "top",
    seasons: ["autumn", "winter"],
    occasions: ["work", "date"],
    styles: ["minimal", "formal"],
    offer: product({
      id: "cat-knit-turtleneck",
      category: "apparel",
      title: "黑色针织高领衫",
      brand: "素色",
      price: { amount: 399, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "black", fit: "slim" },
    }),
  },
  {
    slot: "top",
    seasons: ["spring", "autumn"],
    occasions: ["daily", "date"],
    styles: ["casual", "street"],
    offer: product({
      id: "cat-stripe-longsleeve",
      category: "apparel",
      title: "条纹长袖 T 恤",
      brand: "海边",
      price: { amount: 199, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "striped", fit: "regular" },
    }),
  },
  {
    slot: "bottom",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["daily", "date"],
    styles: ["casual", "street"],
    offer: product({
      id: "cat-jeans-straight",
      category: "apparel",
      title: "直筒深色牛仔裤",
      brand: "丹宁社",
      price: { amount: 459, currency: "CNY" },
      sizeChart: BOTTOMS,
      attributes: { color: "indigo", fit: "regular" },
    }),
  },
  {
    slot: "bottom",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["work", "date"],
    styles: ["formal", "minimal"],
    offer: product({
      id: "cat-trousers-black",
      category: "apparel",
      title: "黑色直筒西裤",
      brand: "剪裁间",
      price: { amount: 499, currency: "CNY" },
      sizeChart: BOTTOMS,
      attributes: { color: "black", fit: "regular" },
    }),
  },
  {
    slot: "bottom",
    seasons: ["spring", "autumn"],
    occasions: ["daily", "work"],
    styles: ["casual", "minimal"],
    offer: product({
      id: "cat-chinos-beige",
      category: "apparel",
      title: "米色休闲裤",
      brand: "日常制衣",
      price: { amount: 359, currency: "CNY" },
      sizeChart: BOTTOMS,
      attributes: { color: "beige", fit: "regular" },
    }),
  },
  {
    slot: "bottom",
    seasons: ["summer"],
    occasions: ["sport", "daily"],
    styles: ["sport", "casual"],
    offer: product({
      id: "cat-shorts-sport",
      category: "apparel",
      title: "轻量运动短裤",
      brand: "轻动",
      price: { amount: 159, currency: "CNY" },
      sizeChart: BOTTOMS,
      attributes: { color: "grey", fit: "regular" },
    }),
  },
  {
    slot: "outerwear",
    seasons: ["winter"],
    occasions: ["work", "date", "daily"],
    styles: ["formal", "minimal"],
    offer: product({
      id: "cat-coat-wool",
      category: "apparel",
      title: "羊毛长款大衣",
      brand: "冬序",
      price: { amount: 1299, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "camel", fit: "regular" },
    }),
  },
  {
    slot: "outerwear",
    seasons: ["spring", "autumn"],
    occasions: ["daily", "work"],
    styles: ["casual", "formal"],
    offer: product({
      id: "cat-trench-coat",
      category: "apparel",
      title: "轻量风衣",
      brand: "日常制衣",
      price: { amount: 699, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "khaki", fit: "regular" },
    }),
  },
  {
    slot: "outerwear",
    seasons: ["autumn", "spring"],
    occasions: ["party", "date"],
    styles: ["street"],
    offer: product({
      id: "cat-leather-jacket",
      category: "apparel",
      title: "黑色皮夹克",
      brand: "街头档案",
      price: { amount: 899, currency: "CNY" },
      sizeChart: TOPS,
      attributes: { color: "black", fit: "regular" },
    }),
  },
  {
    slot: "shoes",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["daily", "date"],
    styles: ["casual", "minimal"],
    offer: product({
      id: "cat-sneakers-white",
      category: "footwear",
      title: "白色小白鞋",
      brand: "步白",
      price: { amount: 499, currency: "CNY" },
      sizeChart: SHOES,
      attributes: { color: "white", material: "leather" },
    }),
  },
  {
    slot: "shoes",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["work", "date"],
    styles: ["formal", "minimal"],
    offer: product({
      id: "cat-loafers-black",
      category: "footwear",
      title: "黑色乐福鞋",
      brand: "履中",
      price: { amount: 699, currency: "CNY" },
      sizeChart: SHOES,
      attributes: { color: "black", material: "leather" },
    }),
  },
  {
    slot: "shoes",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["sport", "daily"],
    styles: ["sport", "casual"],
    offer: product({
      id: "cat-runners-retro",
      category: "footwear",
      title: "复古跑鞋",
      brand: "轻动",
      price: { amount: 599, currency: "CNY" },
      sizeChart: SHOES,
      attributes: { color: "grey", material: "mesh" },
    }),
  },
  {
    slot: "accessory",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["date", "party", "work"],
    styles: ["minimal", "street"],
    offer: product({
      id: "cat-necklace-chain",
      category: "accessory",
      title: "细链条项链",
      brand: "微光",
      price: { amount: 199, currency: "CNY" },
      attributes: { color: "silver", material: "steel" },
    }),
  },
  {
    slot: "accessory",
    seasons: ["spring", "summer", "autumn", "winter"],
    occasions: ["work", "daily"],
    styles: ["minimal"],
    offer: product({
      id: "cat-bag-tote",
      category: "accessory",
      title: "黑色托特包",
      brand: "日常制衣",
      price: { amount: 399, currency: "CNY" },
      attributes: { color: "black", material: "canvas" },
    }),
  },
  {
    slot: "accessory",
    seasons: ["spring", "summer"],
    occasions: ["daily", "party"],
    styles: ["street"],
    offer: product({
      id: "cat-sunglasses-metal",
      category: "accessory",
      title: "金属框墨镜",
      brand: "街头档案",
      price: { amount: 299, currency: "CNY" },
      attributes: { color: "gold", shape: "square" },
    }),
  },
  {
    slot: "accessory",
    seasons: ["autumn", "winter"],
    occasions: ["daily"],
    styles: ["casual", "minimal"],
    offer: product({
      id: "cat-scarf-wool",
      category: "accessory",
      title: "羊毛围巾",
      brand: "冬序",
      price: { amount: 259, currency: "CNY" },
      attributes: { color: "grey", material: "wool" },
    }),
  },
];
