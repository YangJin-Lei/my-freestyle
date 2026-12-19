import type { AssetStore, FitEvaluatorPort, ImageRef, VisualGuideMode } from "@freestyle/sdk";
import { computeBytesSha256 } from "./cache";
import type { PreviewProportionSpec, ResolvedReference } from "./prompts";

export function canGuideAnchor({ topY, bottomY, leftX, rightX }: PreviewProportionSpec["anchor"]) {
  return topY >= 0 && bottomY <= 1 && topY < bottomY && leftX >= 0 && rightX <= 1 && leftX < rightX;
}

export async function resolveVisualGuide({
  mode,
  assetId,
  proportion,
  references,
  resolved,
  maxReferences,
  assets,
  evaluator,
}: {
  mode: VisualGuideMode;
  assetId?: string;
  proportion?: PreviewProportionSpec;
  references: readonly ImageRef[];
  resolved: readonly ResolvedReference[];
  maxReferences?: number;
  assets: AssetStore;
  evaluator?: FitEvaluatorPort;
}) {
  if (mode === "off") return {};
  if (maxReferences !== undefined && references.length >= maxReferences) {
    return { warning: "visual_guide_reference_limit" };
  }
  const garmentIndex = resolved.findIndex(({ role }) => role === "garment");
  const subject = references[0];
  const garment = references[garmentIndex];
  if (!subject || !garment) return { warning: "visual_guide_garment_missing" };
  let bytes: Uint8Array;
  let mime: string;
  if (mode === "client_composite") {
    if (!assetId || resolved.some((ref) => ref.assetId === assetId)) {
      return { warning: "visual_guide_asset_invalid" };
    }
    const asset = await assets.get(assetId);
    if (!asset?.info.mime.startsWith("image/")) return { warning: "visual_guide_asset_invalid" };
    bytes = asset.bytes;
    mime = asset.info.mime;
  } else {
    if (!proportion) return { warning: "visual_guide_calibration_missing" };
    const { topY, bottomY, leftX, rightX } = proportion.anchor;
    if (!canGuideAnchor(proportion.anchor)) {
      return { warning: "visual_guide_anchor_out_of_frame" };
    }
    const base64 = (ref: ImageRef) => ref.uri.slice(ref.uri.indexOf(",") + 1);
    const composition = await evaluator
      ?.composeVisualGuide?.({
        subjectBase64: base64(subject),
        garmentBase64: base64(garment),
        anchor: { topY, bottomY, leftX, rightX },
      })
      .catch(() => undefined);
    if (!composition) return { warning: "visual_guide_evaluator_unavailable" };
    bytes = Buffer.from(composition.imageBase64, "base64");
    mime = composition.mime;
  }
  const fingerprint = {
    role: "visual_guide",
    mime,
    contentSha256: computeBytesSha256(bytes),
  } as const;
  const id = `visual_guide:${fingerprint.contentSha256}`;
  const reference: ImageRef = {
    id,
    kind: "reference",
    role: "visual_guide",
    uri: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
  };
  const resolvedGuide: ResolvedReference = {
    assetId: id,
    role: "visual_guide",
    index: references.length + 1,
  };
  return { mode, fingerprint, reference, resolvedGuide };
}
