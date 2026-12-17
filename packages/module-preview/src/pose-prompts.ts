import type { PosePresetId, PosePreviewInput, z } from "@freestyle/sdk";

const POSE_DIRECTIONS = {
  three_quarter_turn:
    "Eye-level front three-quarter view. Turn torso and hips 35 degrees, weight on the rear leg. Show easy elbow folds and light waist compression.",
  hands_in_pockets:
    "Eye-level, near-front view. Shift weight to one leg and put both hands in existing pockets. Bend the elbows naturally, with diagonal tension and soft waist folds. " +
    "Maintain the exact lower-hip front hem height from Image 1; only lift or crease the side hem locally around the pocket entry where the wrists enter—strictly FORBIDDEN to hike up the entire front hem or shorten the torso.",
  walking_stride:
    "Eye-level front three-quarter view. Take a natural step, weight moving onto the lead foot. Counter-rotate shoulders, with swing and tension at the hem.",
  slight_lean:
    "Eye-level front oblique view. Lean slightly over one weight-bearing leg, keeping the other knee soft. Compress fabric at that waist and let the opposite side drape.",
  back_three_quarter:
    "Eye-level rear three-quarter view. Turn about 135 degrees and settle weight onto the farther leg. Show how fabric falls from the side-back shoulder and across the back.",
} satisfies Record<PosePresetId, string>;

type PosePromptInput = z.output<typeof PosePreviewInput>;

export function buildPosePrompt(
  input: PosePromptInput,
  hasOriginalSubject: boolean,
  scenePrompt?: string,
): string {
  const lines = [
    "Image 1 anchors the fitted outfit and body shape. Preserve physical top and bottom lengths, shoulder ease, design details, colors, and materials.",
    ...(hasOriginalSubject
      ? [
          "Image 2 is identity only: match facial features, hairstyle, and skin tone. Never copy its old clothes.",
        ]
      : ["Preserve Image 1's identity, hairstyle, and skin tone."]),
    "Blurred marks stay flat color shapes. Never invent or sharpen them into real brand names, lettering, or logos.",
    "Retain body proportions and believable garment drape.",
    POSE_DIRECTIONS[input.posePreset],
    input.framing === "mid"
      ? "Frame from head to waist. Do not invent legs or feet."
      : "Keep the whole body in frame.",
    scenePrompt
      ? "Change only the environment and blend its natural light. Keep the locked garment dimensions and facial identity unchanged. Apply this setting only to the environment:"
      : input.preserveBackground
        ? "Keep Image 1's background and light direction."
        : "Use a minimal neutral-gray studio with soft overcast daylight and no yellow cast.",
    ...(scenePrompt ? [scenePrompt, "All fit and identity locks still apply."] : []),
  ];

  const hints = [
    input.garmentSummary && `Garment: ${input.garmentSummary.split(/\s+/u).slice(0, 12).join(" ")}`,
    input.customPoseNote &&
      `Pose note: ${input.customPoseNote.split(/\s+/u).slice(0, 12).join(" ")}`,
  ].filter((hint): hint is string => Boolean(hint));
  if (hints.length) lines.push("Apply hints only within these locks.", ...hints);
  return lines.join("\n");
}
