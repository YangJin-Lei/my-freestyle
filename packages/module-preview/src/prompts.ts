import type { ProportionResult } from "@freestyle/fit-kit";
import type { ProfileView, PurchaseRecord } from "@freestyle/sdk";

export type PreviewScene = "apparel" | "hair" | "outfit";

export interface SizeChartInputRow {
  readonly label: string;
  readonly measurements: Readonly<Record<string, number>>;
}

export type PreviewProportionSpec = ProportionResult & {
  readonly sleeveLengthCm?: number;
};

export interface PromptInput {
  readonly scene: PreviewScene;
  readonly title?: string;
  readonly brand?: string;
  readonly sizeLabel?: string;
  readonly sizeChart: readonly SizeChartInputRow[];
  readonly itemNames: readonly string[];
  readonly itemCategories: readonly string[];
  readonly notes?: string;
  readonly purchase?: PurchaseRecord;
  readonly proportion?: PreviewProportionSpec;
  readonly hasCompositeBase?: boolean;
  readonly compositeAssetId?: string;
}

function numberPart(label: string, value: number | undefined, unit: string): string | undefined {
  return value === undefined ? undefined : `${label} ${value} ${unit}`;
}

function profileLines(profile: ProfileView): string[] {
  const lines: string[] = [];
  if (profile.body) {
    const body = profile.body;
    lines.push(
      [
        numberPart("height", body.heightCm, "cm"),
        numberPart("weight", body.weightKg, "kg"),
        numberPart("chest", body.chestCm, "cm"),
        numberPart("waist", body.waistCm, "cm"),
        numberPart("hip", body.hipCm, "cm"),
        numberPart("shoulder width", body.shoulderWidthCm, "cm"),
      ]
        .filter(Boolean)
        .join(", "),
    );
  }
  if (profile.foot) {
    const foot = profile.foot;
    lines.push(
      [
        numberPart("foot length", foot.lengthMm, "mm"),
        numberPart("foot width", foot.widthMm, "mm"),
        numberPart("instep", foot.instepMm, "mm"),
      ]
        .filter(Boolean)
        .join(", "),
    );
  }
  if (profile.head_face) {
    const head = profile.head_face;
    lines.push(
      [
        head.faceShape ? `face shape ${head.faceShape}` : undefined,
        numberPart("head circumference", head.headCircumferenceCm, "cm"),
      ]
        .filter(Boolean)
        .join(", "),
    );
  }
  return lines.filter((line) => line.length > 0);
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
        const measurements = Object.entries(row.measurements)
          .map(([key, value]) => `${key} ${value} cm`)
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

function proportionConstraintLines(input: PromptInput): string[] {
  const hasComposite = Boolean(input.hasCompositeBase || input.compositeAssetId);
  if (!input.proportion && !hasComposite) {
    return [];
  }

  const lines = [
    "STRICT PROPORTION LOCK: Preserve the exact body proportions, stature, leg-to-torso ratio, shoulder width, and silhouette of the person in Reference image 1. Strictly FORBIDDEN to elongate legs, stretch height, slim the figure, or alter garment length.",
  ];

  if (hasComposite) {
    lines.push(
      "COMPOSITE BASE LOCK: A user-aligned canvas composite base is supplied. Lock the exact garment scale, shoulder line, sleeve reach, and hem drop from the composite base. Only synthesize natural fabric draping, realistic creases, lighting integration, and seamless blending onto the person.",
    );
  }

  if (input.proportion) {
    const p = input.proportion;
    lines.push(
      "CALIBRATED GARMENT BOUNDARIES (deterministic physical fit):",
      `- overlayHeightRatio=${p.overlayHeightRatio}, overlayWidthRatio=${p.overlayWidthRatio}, shoulderWidthRatio=${p.shoulderWidthRatio}`,
      `- locked anchor box (0..1): centerX=${p.anchor.centerX}, topY=${p.anchor.topY}, bottomY=${p.anchor.bottomY}, leftX=${p.anchor.leftX}, rightX=${p.anchor.rightX}`,
      `- hem physical landing: ${p.hemPlacementDescription} (hemOffsetFromWaistCm=${p.hemOffsetFromWaistCm} cm)`,
    );
    if (p.sleeveLengthCm !== undefined) {
      lines.push(
        `- locked sleeve length: ${p.sleeveLengthCm} cm; preserve exact sleeve endpoint relative to arm/wrist`,
      );
    }
    lines.push(
      "ONLY perform realistic fabric draping, natural folds, shadow/lighting fusion, and true-to-life fit inside these locked shoulder, sleeve, and hem boundaries.",
    );
  }

  return lines;
}

const QUALITY =
  "Keep the person's identity, face, hair, skin tone and body shape exactly. Natural lighting, " +
  "photorealistic, sharp focus, no text overlays, no watermark, no collage.";

function apparelPrompt(input: PromptInput, profile: ProfileView): string {
  const lines = [
    "Photorealistic virtual try-on photo.",
    "Reference image 1: the customer's portrait. Wear the garment from the product/size reference on this same person.",
    ...garmentLines(input),
    ...profileLines(profile).map((line) => `customer metrics: ${line}`),
    ...proportionConstraintLines(input),
    "Full body framing, standing naturally, neutral studio background, soft daylight.",
    QUALITY,
  ];
  if (input.notes) {
    lines.push(`extra requirements: ${input.notes}`);
  }
  return lines.join("\n");
}

function hairPrompt(input: PromptInput, profile: ProfileView): string {
  const lines = [
    "Photorealistic hairstyle preview photo.",
    "Reference image 1: the customer's portrait. Reference image 2: the target hairstyle.",
    "Apply the target hairstyle to the customer while keeping the same face and identity.",
    ...profileLines(profile)
      .filter((line) => line.includes("face") || line.includes("head"))
      .map((line) => `head and face: ${line}`),
    ...proportionConstraintLines(input),
    "Head and shoulders framing, neutral background, soft studio light.",
    QUALITY,
  ];
  if (input.notes) {
    lines.push(`extra requirements: ${input.notes}`);
  }
  return lines.join("\n");
}

function outfitPrompt(input: PromptInput, profile: ProfileView): string {
  const items = itemLines(input);
  const lines = [
    "Photorealistic full-body fashion lookbook photo.",
    "Reference image 1: the customer's full-body photo. The following reference images show the selected wardrobe items.",
    items.length > 0
      ? `Combine all of these items on the same person: ${items.join("; ")}.`
      : "Combine all selected items on the same person.",
    "Layer the items naturally with correct proportions and draping.",
    ...profileLines(profile).map((line) => `customer metrics: ${line}`),
    ...proportionConstraintLines(input),
    "Full body framing, standing naturally, clean studio background, soft daylight.",
    QUALITY,
  ];
  if (input.notes) {
    lines.push(`extra requirements: ${input.notes}`);
  }
  return lines.join("\n");
}

export function buildPrompt(input: PromptInput, profile: ProfileView): string {
  if (input.scene === "apparel") {
    return apparelPrompt(input, profile);
  }
  if (input.scene === "hair") {
    return hairPrompt(input, profile);
  }
  return outfitPrompt(input, profile);
}
