import { useEffect } from "react";
import type { GarmentImagesOutput, ParsedUpperItem, ParseUrlOutput } from "../../api";
import { PhotoUpload } from "../../components/PhotoUpload";
import { type I18nKey, useI18n } from "../../lib/i18n";
import { savePhoto } from "../../lib/photoStore";

export type PasteTarget = "product" | "chart";
export function importRoute(result: ParseUrlOutput): {
  tab: "image" | "url";
  hint: I18nKey;
  target: PasteTarget;
} {
  const fallback = result.parseStatus
    ? result.parseStatus !== "parsed"
    : result.status !== "succeeded";
  return {
    tab: fallback ? "image" : "url",
    hint: !fallback
      ? "item.import.done"
      : result.blockReason
        ? `item.import.${result.blockReason}`
        : "item.import.image",
    target: result.item?.imageUrl && !result.item.sizeChart.length ? "chart" : "product",
  };
}

export function fromGarmentImages(
  result: Extract<GarmentImagesOutput, { ocrStatus: "parsed" }>,
): ParsedUpperItem {
  return {
    title: result.name,
    category: result.category ?? "apparel",
    fitStyle: result.fit,
    sizeChart:
      result.sizeRows?.map(({ size, shoulderCm, ...rest }) => ({
        label: size,
        measurements: {
          ...rest,
          ...(shoulderCm === undefined ? {} : { shoulderWidthCm: shoulderCm }),
        },
      })) ?? [],
  };
}

export function GarmentImport(props: {
  product?: string;
  chart?: string;
  target: PasteTarget;
  select: (target: PasteTarget) => void;
  change: (target: PasteTarget, id?: string) => void;
  onError: () => void;
}) {
  const { t } = useI18n();
  const { target, change, onError } = props;
  useEffect(() => {
    function paste(event: ClipboardEvent) {
      const files = Array.from(event.clipboardData?.files ?? [])
        .filter((f) => f.type.startsWith("image/"))
        .slice(0, 2);
      if (!files.length) return;
      event.preventDefault();
      void Promise.all(files.map((file) => savePhoto(file, "upload")))
        .then(([first, second]) => {
          if (first) change(target, first);
          if (second) change(target === "product" ? "chart" : "product", second);
        })
        .catch(onError);
    }
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [target, change, onError]);
  return (
    <>
      <div className="import-tabs">
        <span>Ctrl+V</span>
        {(["product", "chart"] as const).map((slot) => (
          <button
            type="button"
            key={slot}
            aria-pressed={slot === target}
            className={slot === target ? "mirror-seg-btn active" : "mirror-seg-btn"}
            onClick={() => props.select(slot)}
          >
            {t(`item.import.${slot}`)}
          </button>
        ))}
      </div>
      {(["product", "chart"] as const).map((slot) => (
        <div className="compact-upload-row" key={slot}>
          <PhotoUpload
            compact
            expandable
            label={t(`item.import.${slot}`)}
            photoId={props[slot]}
            onChange={(id) => change(slot, id)}
          />
        </div>
      ))}
    </>
  );
}
