import type { LookInput, LookMode, LookOutput, MirrorPreviewInput } from "../../api";
import { assetUrl } from "../../api";
import type { StudioAnchorState } from "./types";

export function lookRoute(
  mode: LookMode,
  anchor: StudioAnchorState | undefined,
  sourceKey: string,
  hasItem: boolean,
) {
  if (mode === "subject_only") return "subject_only_stage2";
  if (anchor && (!anchor.sourceKey || anchor.sourceKey === sourceKey))
    return "reuse_anchor_stage2_only";
  return hasItem ? "chain_stage1_then_stage2" : "subject_only_stage2";
}

export function singleStage(payload: MirrorPreviewInput): NonNullable<LookInput["stage1"]> {
  const { abMode, compareGarment, ...base } = payload;
  return { ...base, scene: payload.scene === "outfit" ? "outfit" : "apparel", candidateCount: 1 };
}

export function resolvedLookAnchor(
  input: LookInput,
  candidate: LookOutput["resolvedAnchor"],
  sourceKey: string,
): StudioAnchorState | undefined {
  if (!candidate || input.mode === "subject_only" || !input.stage1) return;
  const proportion = candidate.proportion;
  return {
    assetId: candidate.assetId,
    localPhotoId: "",
    url: candidate.url || assetUrl(candidate.assetId),
    scene: input.stage1.scene ?? "apparel",
    garmentSummary: input.garmentSummary ?? "",
    proportion: proportion?.cameraPerspective
      ? { ...proportion, cameraPerspective: proportion.cameraPerspective }
      : input.stage1.proportion,
    cached: candidate.cached,
    sourceKey,
  };
}
