import type { MotionPreviewInput } from "@freestyle/sdk";

const MOTION_DIRECTIONS = {
  subtle_breeze:
    "Hold the pose. Let a faint breeze move loose fabric edges and a few strands of hair. Let the cloth settle naturally.",
  slow_turn:
    "Shift weight gently and turn torso and hips together at a steady pace. Let cloth lag slightly, then settle.",
  casual_walk:
    "Take one relaxed step with a small weight transfer and restrained arm swing. Let the hem sway naturally.",
  fabric_showcase:
    "Make a small shoulder and hip shift to show fabric weight, fold recovery, and drape. Keep the fabric's texture and finish.",
} satisfies Record<MotionPreviewInput["motionPreset"], string>;

export function buildMotionPrompt(input: MotionPreviewInput): string {
  return [
    "Keep facial identity, body proportions, garment lengths, fit, colors, and design stable in every frame. Keep unclear labels as color shapes. Use natural cloth motion with no flicker, warping, or frame jumps.",
    input.mode === "first_last_frame_turn"
      ? "Begin at the first image and end at the second image. Follow the shortest natural turn with a steady camera. Apply the motion below only where it fits that transition."
      : "Use the image as the first frame. Keep its framing, background, and light stable.",
    MOTION_DIRECTIONS[input.motionPreset],
    ...(input.customMotionNote
      ? [`Additional motion note, within the locks above: ${input.customMotionNote}`]
      : []),
  ].join("\n");
}
