import {
  type AssetStore,
  CompareFacesInput,
  CompareFacesResult,
  defineCapability,
  type EvaluatorImage,
  type FitEvaluatorPort,
  type ModuleRegistrar,
  type StoredAsset,
} from "@freestyle/sdk";

export function evaluatorImage(asset: StoredAsset): EvaluatorImage {
  return { mime: asset.info.mime, imageBase64: Buffer.from(asset.bytes).toString("base64") };
}

export function registerFaceCapability(
  registrar: ModuleRegistrar,
  assets: AssetStore,
  evaluator?: FitEvaluatorPort,
) {
  registrar.capability(
    defineCapability({
      id: "preview.compareFaces",
      risk: "read",
      input: CompareFacesInput,
      output: CompareFacesResult,
      async handler(input): Promise<CompareFacesResult> {
        const unavailable = { available: false, reason: "evaluator_unavailable" } as const;
        if (!evaluator?.compareFaces) return unavailable;
        const candidateIds = [...new Set(input.candidateAssetIds)];
        const [subject, ...candidates] = await Promise.all(
          [input.subjectAssetId, ...candidateIds].map((assetId) => assets.get(assetId)),
        );
        if (!subject || candidates.some((asset) => !asset)) {
          return { available: false, reason: "asset_not_found" };
        }
        if (
          !subject.info.mime.startsWith("image/") ||
          candidates.some((asset) => !asset?.info.mime.startsWith("image/"))
        ) {
          return { available: false, reason: "image_required" };
        }
        try {
          const scored = CompareFacesResult.safeParse(
            await evaluator.compareFaces({
              subject: evaluatorImage(subject),
              candidates: candidates.flatMap((asset) =>
                asset
                  ? [
                      {
                        assetId: asset.info.id,
                        ...evaluatorImage(asset),
                      },
                    ]
                  : [],
              ),
              subjectHeadTopY: input.subjectHeadTopY,
              returnCrops: input.returnCrops,
            }),
          );
          if (!scored.success) return unavailable;
          if (!scored.data.available) return scored.data;
          const rows = new Map(
            scored.data.candidates.map((candidate) => [candidate.assetId, candidate]),
          );
          const matched = candidateIds.flatMap((id) => {
            const face = rows.get(id);
            return face
              ? [{ ...face, cropBase64: input.returnCrops ? face.cropBase64 : undefined }]
              : [];
          });
          if (!matched.length) return unavailable;
          return {
            ...scored.data,
            subjectCropBase64: input.returnCrops ? scored.data.subjectCropBase64 : undefined,
            candidates: matched,
          };
        } catch {
          return unavailable;
        }
      },
    }),
  );
}
