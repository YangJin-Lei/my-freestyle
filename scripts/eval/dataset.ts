import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  CompareGarmentSchema,
  ImageQualitySchema,
  PosePresetSchema,
  VisualGuideMode,
  z,
} from "../../packages/core/src/index";
import { readImage } from "./images";

const ImageFixture = z
  .object({
    path: z.string().trim().min(1),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/i)
      .optional(),
  })
  .strict();

const normalized = z.number().min(0).max(1);
const Garment = CompareGarmentSchema.extend({
  garmentLengthCm: z.number().positive(),
  garmentShoulderCm: z.number().positive(),
  garmentChestCm: z.number().positive(),
  fabric: z.string().optional(),
}).strict();
const Case = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/i),
    title: z.string().trim().min(1).max(120),
    subject: ImageFixture,
    garmentImage: ImageFixture,
    garment: Garment,
    compareGarment: Garment.omit({ fabric: true }).optional(),
    body: z
      .object({
        heightCm: z.number().positive(),
        shoulderCm: z.number().positive().optional(),
        chestCm: z.number().positive().optional(),
      })
      .strict(),
    anchors: z
      .object({
        headTopY: normalized.optional(),
        footBottomY: normalized.optional(),
        shoulderY: normalized.optional(),
        hipY: normalized.optional(),
        waistY: normalized.optional(),
        shoulderLeftX: normalized.optional(),
        shoulderRightX: normalized.optional(),
      })
      .strict(),
    photoMode: z.enum(["full_body", "half_body"]).default("full_body"),
    candidateCount: z.union([z.literal(1), z.literal(2)]).optional(),
    quality: ImageQualitySchema.optional(),
    visualGuideMode: VisualGuideMode.optional(),
    visualGuideImage: ImageFixture.optional(),
    notes: z.string().max(1500).optional(),
    forceRefresh: z.boolean().default(false),
    expectedHemZone: z.enum(["cropped", "short", "regular", "long_hip", "coat"]).optional(),
    pose: z
      .object({
        preset: PosePresetSchema,
        note: z.string().max(160).optional(),
        framing: z.enum(["full", "mid"]).default("full"),
        scenePresetId: z.string().trim().min(1).max(128).optional(),
        anchor: ImageFixture.optional(),
        quotationAnchor: ImageFixture.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine(
    (
      { compareGarment, candidateCount, anchors, visualGuideMode, visualGuideImage, pose },
      context,
    ) => {
      if (compareGarment && candidateCount === 1) {
        context.addIssue({
          code: "custom",
          path: ["candidateCount"],
          message: "compareGarment requires two candidates",
        });
      }
      if (
        (visualGuideMode === "client_composite" && !visualGuideImage) ||
        (pose?.anchor && visualGuideMode && visualGuideMode !== "off")
      ) {
        context.addIssue({
          code: "custom",
          path: ["visualGuideMode"],
          message:
            "client_composite requires visualGuideImage and visual guides require an apparel step",
        });
      }
      const { headTopY, footBottomY, shoulderY, waistY, shoulderLeftX, shoulderRightX } = anchors;
      if (
        (headTopY !== undefined && footBottomY !== undefined && headTopY >= footBottomY) ||
        (shoulderY !== undefined && waistY !== undefined && shoulderY >= waistY) ||
        (shoulderLeftX !== undefined &&
          shoulderRightX !== undefined &&
          shoulderLeftX >= shoulderRightX)
      ) {
        context.addIssue({
          code: "custom",
          path: ["anchors"],
          message: "invalid landmark ordering",
        });
      }
    },
  );

const Dataset = z
  .object({
    version: z.literal(1),
    name: z.string().trim().min(1),
    cases: z.array(Case).min(1),
  })
  .strict()
  .refine(({ cases }) => new Set(cases.map(({ id }) => id)).size === cases.length, {
    path: ["cases"],
    message: "duplicate case id",
  });

export type EvalCase = z.infer<typeof Case>;
export type FixtureImage = Omit<Awaited<ReturnType<typeof readImage>>, "bytes"> & {
  readonly path: string;
};
export interface PreflightIssue {
  readonly severity: "error" | "warning";
  readonly role: "subject" | "garment" | "pose_anchor" | "quotation_anchor" | "visual_guide";
  readonly message: string;
}
export interface PreparedCase {
  readonly spec: EvalCase;
  readonly subject?: FixtureImage;
  readonly garment?: FixtureImage;
  readonly poseAnchor?: FixtureImage;
  readonly quotationAnchor?: FixtureImage;
  readonly visualGuide?: FixtureImage;
  readonly issues: readonly PreflightIssue[];
}

export async function loadDataset(path: string, selectedIds?: readonly string[]) {
  const filename = resolve(path);
  const source = await readFile(filename);
  const dataset = Dataset.parse(JSON.parse(source.toString("utf8")));
  const selected = selectedIds ? new Set(selectedIds) : undefined;
  const cases = selected ? dataset.cases.filter(({ id }) => selected.has(id)) : dataset.cases;
  if (selected && cases.length !== selected.size) {
    throw new Error(
      `unknown_case_ids: ${[...selected].filter((id) => !cases.some((entry) => entry.id === id)).join(", ")}`,
    );
  }
  return {
    filename,
    name: dataset.name,
    sha256: createHash("sha256").update(source).digest("hex"),
    cases,
  };
}

export async function preflightCase(
  datasetFilename: string,
  spec: EvalCase,
  guideOverride?: VisualGuideMode,
): Promise<PreparedCase> {
  const visualGuideMode = guideOverride ?? spec.visualGuideMode ?? "off";
  if (guideOverride !== undefined) spec = { ...spec, visualGuideMode };
  const issues: PreflightIssue[] = [];
  async function inspect(role: PreflightIssue["role"], fixture?: z.infer<typeof ImageFixture>) {
    if (!fixture) return undefined;
    const relative = fixture.path;
    try {
      const { bytes: _bytes, ...image } = await readImage(
        resolve(dirname(datasetFilename), relative),
      );
      if (fixture.sha256 && image.sha256 !== fixture.sha256.toLowerCase())
        throw new Error("sha256_mismatch");
      const short = Math.min(image.width, image.height);
      if (short < 800) {
        issues.push({
          severity: short < 512 ? "error" : "warning",
          role,
          message: `${relative} ${image.width}×${image.height}, short edge ${short}px < ${short < 512 ? 512 : 800}px`,
        });
      }
      return { ...image, path: relative };
    } catch (error) {
      const code = error instanceof Error ? error.message.split(":")[0] : "image_unreadable";
      issues.push({ severity: "error", role, message: `${relative} (${code})` });
      return undefined;
    }
  }
  const [subject, garment, poseAnchor, quotationAnchor, visualGuide] = await Promise.all([
    inspect("subject", spec.subject),
    inspect("garment", spec.garmentImage),
    inspect("pose_anchor", spec.pose?.anchor),
    inspect("quotation_anchor", spec.pose?.quotationAnchor),
    inspect(
      "visual_guide",
      visualGuideMode === "client_composite" ? spec.visualGuideImage : undefined,
    ),
  ]);
  if (visualGuideMode !== "off" && spec.pose?.anchor) {
    issues.push({
      severity: "error",
      role: "visual_guide",
      message: "visual guides require an apparel step",
    });
  }
  if (visualGuideMode === "client_composite" && !spec.visualGuideImage) {
    issues.push({
      severity: "error",
      role: "visual_guide",
      message: "client_composite requires visualGuideImage",
    });
  }
  return { spec, subject, garment, poseAnchor, quotationAnchor, visualGuide, issues };
}
