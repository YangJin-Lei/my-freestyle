import { classifyHemZone, type HemZone, type ProportionResult } from "@freestyle/fit-kit";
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
  readonly sleeveLengthCm?: number;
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
  readonly sleeveLengthCm?: number;
  readonly fit?: string;
  readonly fabric?: string;
  readonly layout?: {
    readonly centerX: number;
    readonly topY: number;
    readonly widthRatio: number;
    readonly heightRatio: number;
  };
}

export interface GarmentPromptSpec {
  readonly fit?: string;
  readonly fabric?: string;
  readonly selectedSize?: string;
  readonly sizeSource?: "manual" | "selected_row" | "first_row";
  readonly garmentLengthCm?: number;
  readonly garmentShoulderCm?: number;
  readonly garmentChestCm?: number;
  readonly sleeveLengthCm?: number;
}

export interface ResolvedReference {
  readonly index: number;
  readonly assetId: string;
  readonly role:
    | "subject"
    | "garment"
    | "size_chart"
    | "composite_base"
    | "outfit_item"
    | "visual_guide"
    | "history_tag";
  readonly label?: string;
  readonly slot?: string;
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
  readonly garment?: GarmentPromptSpec;
  readonly effectiveHeightCm?: number;
  readonly resolvedReferences?: readonly ResolvedReference[];
  readonly preferenceHint?: string;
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
function canonicalProfileLines(profile: ProfileView, effectiveHeightCm?: number): string[] {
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
  if (!profile.body && effectiveHeightCm !== undefined) {
    lines.push(`body: height ${effectiveHeightCm} cm`);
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

const STRICT_PROPORTION_RULE =
  "STRICT PROPORTION LOCK: Match the visible crop, background, lighting and camera perspective of Image 1. " +
  "Keep the person's original pose, body shape and position at the same normalized frame coordinates. " +
  "Preserve head and foot locations where visible. Keep all cropped-off anatomy out of the frame. " +
  "For half-body photos, do not add legs or feet or zoom out. Edit only the requested region.";

const UPPER_GARMENT_EDIT_LOCK =
  "LOCAL UPPER-GARMENT EDIT ONLY: Use Image 1 as the base image, without recreating the portrait. " +
  "Replace only the upper garment, including pixels newly occluded by its sleeves or hem. " +
  "Treat the face and facial features (eyes, nose, mouth and teeth), hair, visible skin and skin tone, " +
  "exposed pants, shoes, and background as immutable source pixels, and preserve the exact original lower garment type (e.g. sweatpants, trousers, skirt) without adding zippers or flies that do not exist in Image 1. " +
  "Do not redraw, retouch, beautify, sharpen, relight, recolor, or otherwise alter these regions. Keep the original shadows and highlights there.";

const ABSOLUTE_HEM_LOCK =
  "ABSOLUTE HEM LOCK: Ignore and replace Image 1's original upper-garment hem. The new hem must land at its calibrated target; never snap it to the old T-shirt or underlayer edge. " +
  "A ribbed band may lightly hug the body at the target line. Its elastic must never make the hem ride up, bunch, or shorten the garment body.";

const GARMENT_MARKING_LOCK =
  "NO INVENTED BRANDING OR MICRODETAIL: If a small logo, badge, or text in the garment reference is blurry, " +
  "partly obscured, or illegible, preserve only its approximate shape, placement, and flat color patch. " +
  "Never invent, replace, upscale, or sharpen it into legible lettering or any real-world brand name, logo, or symbol. " +
  "Do not reconstruct missing embroidery or fine patterns, even if the garment title or brand is known.";

const GARMENT_PRIORITY =
  "The calibrated spatial garment-body and sleeve boundaries take priority over flat-lay proportions " +
  "and layout suggestions. Naturally extend or shorten the garment body between the target shoulder " +
  "and hem coordinates, and adapt sleeve drape to its own target without changing the person's pose or shape.";

function buildStaticPrefix(input: PromptInput, profile: ProfileView): string {
  const hair = input.scene === "hair";
  const profileEntries = canonicalProfileLines(profile, input.effectiveHeightCm);
  return [
    "[STATIC PREFIX - SUBJECT & PHYSICAL INVARIANTS]",
    hair ? "Photorealistic hairstyle edit." : "Photorealistic virtual try-on edit.",
    "Image 1 (subject benchmark): the original photo. Keep this person's face, identity, skin tone and stature.",
    hair ? "Change only the hair." : "Keep the original hair and edit only the requested garments.",
    STRICT_PROPORTION_RULE,
    ...(input.scene === "apparel" ? [UPPER_GARMENT_EDIT_LOCK, ABSOLUTE_HEM_LOCK] : []),
    ...(!hair ? [GARMENT_MARKING_LOCK] : []),
    "Render naturally, with no added text, watermarks, or collage.",
    ...profileEntries
      .filter((line) => !hair || line.startsWith("head_face:"))
      .map((line) => `customer metrics (${line})`),
  ].join("\n");
}

function garmentLines(input: PromptInput): string[] {
  const purchase = input.purchase;
  const lines: string[] = [];
  const title = purchase?.title ?? input.title;
  const brand = purchase?.brand ?? input.brand;
  const garment = input.garment;
  const sizeLabel = garment?.selectedSize ?? input.sizeLabel ?? purchase?.sizeLabel;
  if (title) {
    lines.push(`garment: ${title}`);
  }
  if (brand) {
    lines.push(`brand: ${brand}`);
  }
  if (sizeLabel) {
    lines.push(
      `requested size: ${sizeLabel}${garment?.sizeSource ? ` (source: ${garment.sizeSource})` : ""}`,
    );
  }
  const dimensions = [
    numberPart("length", garment?.garmentLengthCm, "cm"),
    numberPart("shoulder width", garment?.garmentShoulderCm, "cm"),
    numberPart("chest circumference", garment?.garmentChestCm, "cm"),
    numberPart("sleeve length", garment?.sleeveLengthCm, "cm"),
  ].filter(Boolean);
  if (dimensions.length > 0) lines.push(`effective garment measurements: ${dimensions.join(", ")}`);
  if (garment?.fit) lines.push(`garment fit: ${garment.fit}`);
  if (garment?.fabric) lines.push(`garment fabric: ${garment.fabric}`);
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
    lines.push(
      `size chart (for context; use the effective measurements above when provided): ${chart}`,
    );
  }
  return lines;
}

function itemLines(input: PromptInput): string[] {
  return input.itemNames.map((name, index) => {
    const category = input.itemCategories[index];
    return category ? `${category}: ${name}` : name;
  });
}

function resolvePromptHemTier(
  input: PromptInput,
  profile: ProfileView,
): { zone: HemZone; hipOffset?: number } | undefined {
  const p = input.proportion;
  if (p) {
    const zone = p.hemZone ?? classifyHemZone(p.hemOffsetFromWaistCm, p.hemOffsetFromHipCm);
    return { zone, hipOffset: p.hemOffsetFromHipCm };
  }
  const heightCm = profile.body?.heightCm ?? input.effectiveHeightCm;
  const lengthCm = input.garment?.garmentLengthCm;
  if (heightCm && heightCm > 0 && lengthCm !== undefined && lengthCm > 0) {
    const hpsToWaist = heightCm * 0.27;
    const waistToHip = heightCm * 0.105;
    const waistOffset = Math.round((lengthCm - hpsToWaist) * 10) / 10;
    const hipOffset = Math.round((waistOffset - waistToHip) * 10) / 10;
    return {
      zone: classifyHemZone(waistOffset, hipOffset),
      hipOffset,
    };
  }
  return undefined;
}

function apparelHemCoverage(input: PromptInput, profile: ProfileView): string | undefined {
  if (input.scene !== "apparel") return undefined;
  const tier = resolvePromptHemTier(input, profile);
  if (!tier) return undefined;

  const neutralInvariant =
    "Apply this coverage only where the corresponding body and lower-garment region lies inside the original crop. " +
    "Preserve the exact original lower garment type (e.g. sweatpants, trousers, skirt) without adding zippers or flies that do not exist in Image 1. " +
    "Never redraw the lower garment or change the crop.";

  switch (tier.zone) {
    case "cropped":
      return (
        "CROPPED GARMENT COVERAGE (REQUIRED): Keep this garment waist-length or cropped at or above the waistband, " +
        "fully exposing the waistband and upper hip of the original lower garment. Strictly FORBIDDEN to lengthen " +
        "the garment past the waistband or cover the crotch line due to flat-lay proportions. " +
        neutralInvariant
      );
    case "short":
      return (
        "SHORT GARMENT COVERAGE (REQUIRED): Stop at the calibrated line above the upper hip. " +
        "When that line is below the waist, cover the waistband and any drawstrings above the hem; never ride back above the waistband to reveal them. " +
        "Keep the mid-to-lower hip and crotch line exposed. " +
        neutralInvariant
      );
    case "regular":
      return (
        "REGULAR GARMENT COVERAGE (REQUIRED): The front hem must pass completely below the original waistband and every drawstring or tie tip, then settle at the calibrated mid-hip line. " +
        "Never stop above the waistband or leave drawstring ends visible; keep the original lower garment intact under the overlap. " +
        neutralInvariant
      );
    case "long_hip":
      if (tier.hipOffset !== undefined && tier.hipOffset >= 8) {
        return (
          "LONG GARMENT COVERAGE (REQUIRED): Vertically lengthen the garment body below the fixed shoulder line, " +
          "overriding shorter flat-lay silhouette inertia. The front hem must fully cover the waistband, drawstrings, entire hip " +
          "and crotch line, resting onto the upper thigh. Strictly FORBIDDEN to render a waist-length or cropped hem leaving the crotch line exposed. " +
          neutralInvariant
        );
      }
      return (
        "MID-LONG GARMENT COVERAGE (REQUIRED): Extend the new garment clearly past the original top hem whenever it lies above the calibrated line. " +
        "Fully cover the waistband, drawstrings, and upper and mid hip toward the crotch, then stop at the calibrated line. " +
        neutralInvariant
      );
    case "coat":
      return (
        "LONG COAT / TRENCH COVERAGE (REQUIRED): Land the coat's front hem exactly on the calibrated bottomY line. " +
        "For a target at the knee or upper calf, extend all the way to that line; do not substitute a shorter above-knee silhouette or stop 50 pixels above the target. " +
        "Strictly FORBIDDEN to truncate or shrink this coat hem up to the upper thigh root or hip line. " +
        neutralInvariant
      );
  }
}

function dynamicCalibrationLines(input: PromptInput, hemCoverage?: string): string[] {
  const p = input.proportion;
  if (!p) return hemCoverage ? [hemCoverage] : [];
  const lines = [
    "CALIBRATED GARMENT BOUNDARIES (normalized to Image 1):",
    `- overlayHeightRatio=${p.overlayHeightRatio}, overlayWidthRatio=${p.overlayWidthRatio}, shoulderWidthRatio=${p.shoulderWidthRatio}`,
    `- target anchor box (topY starts at HPS side-neck): centerX=${p.anchor.centerX}, topY=${p.anchor.topY}, bottomY=${p.anchor.bottomY}, leftX=${p.anchor.leftX}, rightX=${p.anchor.rightX}`,
    `- hem physical landing: target bottomY=${p.anchor.bottomY}. ${hemCoverage ? "Start at this coordinate, then check the required visible coverage below." : "This coordinate governs the edit."} The measured waist offset is ${p.hemOffsetFromWaistCm} cm; it is contextual rather than a separate projected target.`,
  ];
  const sleeveLength = p.sleeveLengthCm ?? input.garment?.sleeveLengthCm;
  if (sleeveLength !== undefined) {
    lines.push(
      `- calibrated sleeve length: ${sleeveLength} cm. Keep the original arm pose and respect its calibrated reach.`,
    );
  }
  if (p.cameraPerspective?.promptCue) {
    lines.push(`- camera perspective constraint: ${p.cameraPerspective.promptCue}`);
  }
  if (hemCoverage) lines.push(hemCoverage);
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
  const dims = [
    numberPart("length", item.measurements?.lengthCm, "cm"),
    numberPart("shoulder", item.measurements?.shoulderWidthCm, "cm"),
    numberPart("chest", item.measurements?.chestCm, "cm"),
    numberPart("sleeve length", item.sleeveLengthCm ?? item.measurements?.sleeveLengthCm, "cm"),
  ].filter(Boolean);
  if (dims.length > 0) details.push(`measurements: ${dims.join(", ")}`);
  if (item.fit) details.push(`fit: ${item.fit}`);
  if (item.fabric) details.push(`fabric: ${item.fabric}`);
  const placement = item.layout ?? item.placement;
  if (placement) {
    const pos = Object.entries(placement)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${value}`);
    details.push(`placement: ${pos.join(", ")}`);
  }
  const suffix = details.length > 0 ? ` [${details.join("; ")}]` : "";
  return `- ${imageRef} -> ${slotText}${titleText}: apply this item's design details, color, pattern, and fabric texture to the ${slotText} region${suffix}.`;
}

function referenceLines(input: PromptInput): string[] {
  const garment = input.resolvedReferences?.find((ref) => ref.role === "garment");
  return (input.resolvedReferences ?? []).flatMap((ref) => {
    if (ref.role === "subject") return [];
    const label = ref.label ? ` (${ref.label})` : "";
    const slot = ref.slot ? ` for the ${describeSlot(ref.slot)} slot` : "";
    const meaning = {
      garment:
        input.scene === "hair" ? "target hairstyle reference." : "target garment design reference.",
      size_chart:
        "size chart for measurements only. Never copy artwork, text, or garment style from this image.",
      history_tag:
        "historical size tag for size information only. Never copy it as a garment or style reference.",
      composite_base:
        "proportional layout base. Use only as a placement guide; the calibrated boundaries and Image 1 stay authoritative.",
      outfit_item: `wardrobe item design reference${slot}.`,
      visual_guide: `2D SPATIAL GUIDE. Match its exact hem termination height, coverage and shoulder silhouette on Image 1. Never copy the flat cutout, stiff edges or pasted-on look. Render the real fabric and construction from Image ${garment?.index ?? 2} with natural three-dimensional folds, Image 1 lighting, and correct arm occlusion.`,
    }[ref.role];
    return [`- Image ${ref.index}${label}: ${meaning}`];
  });
}

function buildDynamicSuffix(input: PromptInput, profile: ProfileView): string {
  const labels = {
    apparel: "TARGET GARMENT & CALIBRATION",
    hair: "TARGET HAIRSTYLE",
    outfit: "OUTFIT COMPOSITION",
  };
  const lines = [`[DYNAMIC SUFFIX - ${labels[input.scene]}]`, ...referenceLines(input)];
  if (input.scene === "hair") {
    lines.push("Apply the requested hairstyle to the same visible subject.");
  } else {
    const hasProductImage = input.resolvedReferences?.some(
      (ref) => ref.role === "garment" || ref.role === "outfit_item",
    );
    lines.push(
      hasProductImage
        ? "Preserve neckline, cut details, print and fabric texture from the identified product references."
        : "Use the written garment details to guide appearance.",
    );
    lines.push(GARMENT_PRIORITY);
    if (input.scene === "apparel") {
      lines.push(...garmentLines(input));
    } else if (input.outfitItems?.length) {
      lines.push(
        "GARMENT ITEM CORRESPONDENCE (follow exact image numbers and slots where a reference exists):",
        ...input.outfitItems.map(formatOutfitItemInstruction),
        "STRICT COMPOSITIONAL FIDELITY: Include the listed items in their slots, using text for items without images; layer naturally.",
      );
    } else {
      const items = itemLines(input);
      if (items.length) lines.push(`Combine these items: ${items.join("; ")}.`);
    }
    lines.push(...dynamicCalibrationLines(input, apparelHemCoverage(input, profile)));
  }
  if (input.notes)
    lines.push(`extra requirements (within the edit constraints above): ${input.notes}`);
  if (input.scene === "apparel" && input.preferenceHint) {
    lines.push(
      `LOW PRIORITY PREFERENCE (subtle drape and ease only, measured garment length and shoulder anchors remain highest priority): ${input.preferenceHint}`,
    );
  }
  return lines.join("\n");
}

export function buildPromptParts(input: PromptInput, profile: ProfileView): PromptParts {
  return {
    staticPrefix: buildStaticPrefix(input, profile),
    dynamicSuffix: buildDynamicSuffix(input, profile),
  };
}

export function buildPrompt(input: PromptInput, profile: ProfileView): string {
  const { staticPrefix, dynamicSuffix } = buildPromptParts(input, profile);
  return dynamicSuffix ? `${staticPrefix}\n${dynamicSuffix}` : staticPrefix;
}
