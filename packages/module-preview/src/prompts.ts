import type { ProportionResult } from "@freestyle/fit-kit";
import type { ProfileView, PurchaseRecord } from "@freestyle/sdk";

export type PreviewScene = "apparel" | "hair" | "outfit";

export interface SizeChartInputRow {
  readonly label: string;
  readonly measurements: Readonly<Record<string, number>>;
}

export type PreviewProportionSpec = Omit<ProportionResult, "cameraPerspective"> & {
  readonly garmentLengthCm?: number;
  readonly sleeveLengthCm?: number;
  readonly cameraPerspective?: ProportionResult["cameraPerspective"];
};

export interface OutfitItemMeasurementsPrompt {
  readonly lengthCm?: number;
  readonly shoulderWidthCm?: number;
  readonly chestCm?: number;
}

export interface OutfitItemPlacementPrompt {
  readonly x: number;
  readonly y: number;
  readonly widthRatio?: number;
  readonly heightRatio?: number;
}

export interface OutfitItemPromptSpec {
  readonly slot: string;
  readonly title?: string;
  readonly assetId?: string;
  readonly imageIndex?: number;
  readonly measurements?: OutfitItemMeasurementsPrompt;
  readonly placement?: OutfitItemPlacementPrompt;
}

export interface PromptInput {
  readonly scene: PreviewScene;
  readonly title?: string;
  readonly brand?: string;
  readonly sizeLabel?: string;
  readonly sizeChart: readonly SizeChartInputRow[];
  readonly itemNames: readonly string[];
  readonly itemCategories: readonly string[];
  readonly outfitItems?: readonly OutfitItemPromptSpec[];
  readonly notes?: string;
  readonly purchase?: PurchaseRecord;
  readonly proportion?: PreviewProportionSpec;
  readonly hasCompositeBase?: boolean;
  readonly compositeAssetId?: string;
}

export interface PromptParts {
  readonly staticPrefix: string;
  readonly dynamicSuffix: string;
}

function numberPart(label: string, value: number | undefined, unit: string): string | undefined {
  return value === undefined || !Number.isFinite(value) ? undefined : `${label} ${value} ${unit}`;
}

/**
 * Canonical 规范化用户身体与头脸档案：剥离无关抖动字段并固定键序，保障前缀字节级稳定。
 */
function canonicalProfileLines(profile: ProfileView): string[] {
  const lines: string[] = [];
  if (profile.body) {
    const body = profile.body;
    const parts = [
      numberPart("height", body.heightCm, "cm"),
      numberPart("weight", body.weightKg, "kg"),
      numberPart("chest", body.chestCm, "cm"),
      numberPart("waist", body.waistCm, "cm"),
      numberPart("hip", body.hipCm, "cm"),
      numberPart("shoulder width", body.shoulderWidthCm, "cm"),
    ].filter((item): item is string => Boolean(item));
    if (parts.length > 0) {
      lines.push(`body: ${parts.join(", ")}`);
    }
  }
  if (profile.foot) {
    const foot = profile.foot;
    const parts = [
      numberPart("foot length", foot.lengthMm, "mm"),
      numberPart("foot width", foot.widthMm, "mm"),
      numberPart("instep", foot.instepMm, "mm"),
    ].filter((item): item is string => Boolean(item));
    if (parts.length > 0) {
      lines.push(`foot: ${parts.join(", ")}`);
    }
  }
  if (profile.head_face) {
    const head = profile.head_face;
    const parts = [
      head.faceShape ? `face shape ${head.faceShape}` : undefined,
      head.hairDensity ? `hair density ${head.hairDensity}` : undefined,
      head.hairTexture ? `hair texture ${head.hairTexture}` : undefined,
      head.hairline ? `hairline ${head.hairline}` : undefined,
      head.crownHeight ? `crown height ${head.crownHeight}` : undefined,
      numberPart("head circumference", head.headCircumferenceCm, "cm"),
    ].filter((item): item is string => Boolean(item));
    if (parts.length > 0) {
      lines.push(`head_face: ${parts.join(", ")}`);
    }
  }
  return lines;
}

const QUALITY_INVARIANTS =
  "Keep the person's identity, face, hair, skin tone and body shape exactly. Natural lighting, " +
  "photorealistic, sharp focus, no text overlays, no watermark, no collage.";

const STRICT_PROPORTION_RULE =
  "STRICT PROPORTION LOCK: Preserve the exact frame boundaries, canvas crop, top/bottom margins, " +
  "and the exact pixel coordinates of the person's head-top and feet in Image 1. " +
  "Strictly FORBIDDEN to zoom, pan, re-crop, shift the person up/down, alter top/bottom whitespace ratios, " +
  "elongate legs, stretch height, slim the figure, or alter garment length.";

function buildStaticPrefix(scene: PreviewScene, profile: ProfileView): string {
  const profileEntries = canonicalProfileLines(profile);
  if (scene === "hair") {
    const headLines = profileEntries.filter((line) => line.startsWith("head_face:"));
    return [
      "[STATIC PREFIX - SUBJECT & PHYSICAL INVARIANTS]",
      "Photorealistic hairstyle preview photo.",
      "Image 1 (subject benchmark): the customer's original portrait. Always keep Image 1 as the immutable subject identity, face, skin tone, and head proportions.",
      STRICT_PROPORTION_RULE,
      "Head and shoulders framing, neutral background, soft studio light.",
      QUALITY_INVARIANTS,
      ...(headLines.length > 0 ? headLines.map((line) => `customer ${line}`) : []),
    ].join("\n");
  }

  if (scene === "outfit") {
    return [
      "[STATIC PREFIX - SUBJECT & PHYSICAL INVARIANTS]",
      "Photorealistic full-body compositional virtual try-on fashion lookbook photo.",
      "Image 1 (subject benchmark): the customer's original full-body photo. Strictly preserve this person's face, identity, hair, skin tone, stature, and body proportions.",
      STRICT_PROPORTION_RULE,
      "Full body framing, standing naturally, clean studio background, soft daylight.",
      QUALITY_INVARIANTS,
      ...(profileEntries.length > 0
        ? profileEntries.map((line) => `customer metrics (${line})`)
        : []),
    ].join("\n");
  }

  return [
    "[STATIC PREFIX - SUBJECT & PHYSICAL INVARIANTS]",
    "Photorealistic virtual try-on photo.",
    "Image 1 (subject benchmark): the customer's original portrait. Wear the target garment on this same person.",
    STRICT_PROPORTION_RULE,
    "Full body framing, standing naturally, neutral studio background, soft daylight.",
    QUALITY_INVARIANTS,
    ...(profileEntries.length > 0
      ? profileEntries.map((line) => `customer metrics (${line})`)
      : []),
  ].join("\n");
}

function garmentLines(input: PromptInput): string[] {
  const purchase = input.purchase;
  const lines: string[] = [];
  const title = purchase?.title ?? input.title;
  const brand = purchase?.brand ?? input.brand;
  const sizeLabel = purchase?.sizeLabel ?? input.sizeLabel;
  if (title) {
    lines.push(`garment: ${title}`);
  }
  if (brand) {
    lines.push(`brand: ${brand}`);
  }
  if (sizeLabel) {
    lines.push(`requested size: ${sizeLabel}`);
  }
  if (input.sizeChart.length > 0) {
    const chart = input.sizeChart
      .map((row) => {
        const measurements = Object.keys(row.measurements)
          .sort()
          .map((key) => `${key} ${row.measurements[key]} cm`)
          .join(", ");
        return `${row.label} (${measurements})`;
      })
      .join("; ");
    lines.push(`size chart: ${chart}`);
  }
  if (purchase?.sizeAssetId) {
    lines.push("use the attached size tag photo to keep the size markings accurate");
  }
  return lines;
}

function itemLines(input: PromptInput): string[] {
  return input.itemNames.map((name, index) => {
    const category = input.itemCategories[index];
    return category ? `${category}: ${name}` : name;
  });
}

function dynamicCalibrationLines(input: PromptInput): string[] {
  const hasComposite = Boolean(input.hasCompositeBase || input.compositeAssetId);
  if (!input.proportion && !hasComposite) {
    return [];
  }

  const lines: string[] = [];
  if (hasComposite) {
    lines.push(
      "COMPOSITE BASE LOCK: A user-aligned canvas composite base is supplied. Lock the exact garment scale, shoulder line, sleeve reach, and hem drop from the composite base. Only synthesize natural fabric draping, realistic creases, lighting integration, and seamless blending onto the person.",
    );
  }

  if (input.proportion) {
    const p = input.proportion;
    const chartLength = input.sizeChart.find(
      (row) => row.measurements.garmentLengthCm ?? row.measurements.lengthCm,
    );
    const garmentLengthCm =
      p.garmentLengthCm ??
      chartLength?.measurements.garmentLengthCm ??
      chartLength?.measurements.lengthCm;
    lines.push(
      "CALIBRATED GARMENT BOUNDARIES (deterministic physical fit):",
      `- overlayHeightRatio=${p.overlayHeightRatio}, overlayWidthRatio=${p.overlayWidthRatio}, shoulderWidthRatio=${p.shoulderWidthRatio}`,
      `- locked anchor box (0..1, topY from HPS side-neck): centerX=${p.anchor.centerX}, topY=${p.anchor.topY}, bottomY=${p.anchor.bottomY}, leftX=${p.anchor.leftX}, rightX=${p.anchor.rightX}`,
      `- hem physical landing: ${p.hemPlacementDescription} (hemOffsetFromWaistCm=${p.hemOffsetFromWaistCm} cm)`,
      `- ANATOMICAL HEM ADAPTATION: If "${p.hemPlacementDescription}" conflicts with the flat-lay product image's visual proportions or inertia, vertically extend or shorten the garment body strictly to match the target anatomical landmarks (waistline, fly/crotch, wrist, or fingertips) while naturally preserving collar scale, pockets, and fabric ratios.`,
    );
    if (
      (garmentLengthCm !== undefined && (garmentLengthCm < 62 || garmentLengthCm > 72)) ||
      p.hemOffsetFromWaistCm <= -3 ||
      p.hemOffsetFromHipCm >= 5
    ) {
      const lengthTag = garmentLengthCm !== undefined ? `${garmentLengthCm} cm` : "extreme length";
      lines.push(
        `- CRITICAL HEM LENGTH PRIORITY (${lengthTag}): Strictly render the garment hem at "${p.hemPlacementDescription}" (bottomY=${p.anchor.bottomY}). Obey the physical hem landing anchor above flat-lay product photo proportions or visual inertia.`,
      );
    }
    if (p.sleeveLengthCm !== undefined) {
      lines.push(
        `- locked sleeve length: ${p.sleeveLengthCm} cm; preserve exact sleeve endpoint relative to arm/wrist`,
      );
    }
    if (p.cameraPerspective?.promptCue) {
      lines.push(`- camera perspective constraint: ${p.cameraPerspective.promptCue}`);
    }
    lines.push(
      "ONLY perform realistic fabric draping, natural folds, shadow/lighting fusion, and true-to-life fit inside these locked shoulder, sleeve, and hem boundaries.",
    );
  }

  return lines;
}

const SLOT_LABEL: Readonly<Record<string, string>> = {
  top: "上衣 (top)",
  bottom: "裤装/下装 (bottom)",
  outerwear: "外套 (outerwear)",
  dress: "连衣裙 (dress)",
  shoes: "鞋履 (shoes)",
  footwear: "鞋履 (footwear)",
  accessory: "配饰 (accessory)",
  bag: "包袋 (bag)",
};

function describeSlot(slot: string): string {
  const normalized = slot.trim().toLowerCase();
  return SLOT_LABEL[normalized] ?? slot;
}

function formatOutfitItemInstruction(item: OutfitItemPromptSpec): string {
  const slotText = describeSlot(item.slot);
  const titleText = item.title ? `「${item.title}」` : "";
  const imageRef =
    item.imageIndex !== undefined
      ? `Image ${item.imageIndex}`
      : "text description only (no separate product image)";
  const details: string[] = [];
  if (item.measurements) {
    const dims = [
      numberPart("length", item.measurements.lengthCm, "cm"),
      numberPart("shoulder", item.measurements.shoulderWidthCm, "cm"),
      numberPart("chest", item.measurements.chestCm, "cm"),
    ].filter(Boolean);
    if (dims.length > 0) {
      details.push(`measurements: ${dims.join(", ")}`);
    }
  }
  if (item.placement) {
    const pos = [
      `x=${item.placement.x}`,
      `y=${item.placement.y}`,
      item.placement.widthRatio !== undefined
        ? `widthRatio=${item.placement.widthRatio}`
        : undefined,
      item.placement.heightRatio !== undefined
        ? `heightRatio=${item.placement.heightRatio}`
        : undefined,
    ].filter(Boolean);
    details.push(`placement: ${pos.join(", ")}`);
  }
  const suffix = details.length > 0 ? ` [${details.join("; ")}]` : "";
  return `- ${imageRef} -> ${slotText}${titleText}: apply this item's exact design, silhouette, color, pattern, and fabric texture to the ${slotText} region${suffix}.`;
}

function buildDynamicSuffix(input: PromptInput): string {
  if (input.scene === "hair") {
    const lines = [
      "[DYNAMIC SUFFIX - TARGET HAIRSTYLE]",
      "Reference image 2: the target hairstyle. Apply the target hairstyle to Image 1 while keeping the same face and identity.",
      ...dynamicCalibrationLines(input),
    ];
    if (input.notes) {
      lines.push(`extra requirements: ${input.notes}`);
    }
    return lines.join("\n");
  }

  if (input.scene === "outfit") {
    const hasComposite = Boolean(input.hasCompositeBase || input.compositeAssetId);
    const items = itemLines(input);
    const outfitItems = input.outfitItems ?? [];
    const lines: string[] = ["[DYNAMIC SUFFIX - OUTFIT COMPOSITION]"];

    if (hasComposite) {
      lines.push(
        "- Image 2 (proportional layout base): the user-arranged proportional layout composite. Use Image 2 as the strict overall composition, garment landing positions, and garment-to-body scale reference.",
      );
    }

    if (outfitItems.length > 0) {
      lines.push(
        "GARMENT ITEM CORRESPONDENCE (follow exact image numbers and slots):",
        ...outfitItems.map(formatOutfitItemInstruction),
        "STRICT COMPOSITIONAL FIDELITY: Render EVERY listed garment and item above in its assigned slot using the authentic style, material, and details from its corresponding Image 3..N reference. Strictly FORBIDDEN to omit any item, swap slots, invent unrequested clothing, or alter body/garment proportions.",
      );
    } else {
      lines.push(
        hasComposite
          ? "Image 3..N show the individual wardrobe items. Combine all selected items naturally on the person in Image 1 following the layout in Image 2."
          : "The following reference images (Image 2..N) show the selected wardrobe items. Combine all of them on the person in Image 1.",
        items.length > 0
          ? `Combine all of these items on the same person: ${items.join("; ")}.`
          : "Combine all selected items on the same person.",
      );
    }

    lines.push(
      "Layer the items naturally with realistic fabric draping, creases, and lighting integration.",
      ...dynamicCalibrationLines(input),
    );
    if (input.notes) {
      lines.push(`extra requirements: ${input.notes}`);
    }
    return lines.join("\n");
  }

  const lines = [
    "[DYNAMIC SUFFIX - TARGET GARMENT & CALIBRATION]",
    ...garmentLines(input),
    ...dynamicCalibrationLines(input),
  ];
  if (input.notes) {
    lines.push(`extra requirements: ${input.notes}`);
  }
  return lines.join("\n");
}

export function buildPromptParts(input: PromptInput, profile: ProfileView): PromptParts {
  return {
    staticPrefix: buildStaticPrefix(input.scene, profile),
    dynamicSuffix: buildDynamicSuffix(input),
  };
}

export function buildPrompt(input: PromptInput, profile: ProfileView): string {
  const { staticPrefix, dynamicSuffix } = buildPromptParts(input, profile);
  return dynamicSuffix ? `${staticPrefix}\n${dynamicSuffix}` : staticPrefix;
}
