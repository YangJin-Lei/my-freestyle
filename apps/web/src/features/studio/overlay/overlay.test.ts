import { describe, expect, it, vi } from "vitest";
import { calibrateGarmentProportion } from "../../../lib/proportion";
import { buildStudioApparelPayload } from "../studioPayloads";
import {
  computeBaseLayerBox,
  computeContainRect,
  computeEffectiveLayerBox,
  createOverlayLayer,
  encodeOverlayDragPayload,
  exportVisualGuideBlob,
  parseOverlayDragPayload,
  resizeOverlayLayer,
  sortOverlayLayers,
} from "./overlayCompositor";

describe("studio 2D overlay compositor & coordinate engine", () => {
  it("computes exact object-fit:contain sub-rectangle for portrait and wide containers", () => {
    const pillarbox = computeContainRect(500, 800, 900, 1800);
    expect(pillarbox.width).toBeCloseTo(400, 4);
    expect(pillarbox.height).toBeCloseTo(800, 4);
    expect(pillarbox.x).toBeCloseTo(50, 4);
    expect(pillarbox.y).toBeCloseTo(0, 4);

    const letterbox = computeContainRect(400, 800, 1000, 1000);
    expect(letterbox.width).toBeCloseTo(400, 4);
    expect(letterbox.height).toBeCloseTo(400, 4);
    expect(letterbox.x).toBeCloseTo(0, 4);
    expect(letterbox.y).toBeCloseTo(200, 4);
  });

  it("links overlay box height and width directly to fit-kit physical garment measurements", () => {
    const baseInput = {
      photo: { imageWidth: 900, imageHeight: 1200 },
      anchors: {
        headTopY: 0.08,
        footBottomY: 0.92,
        shoulderLeftX: 0.34,
        shoulderRightX: 0.66,
      },
      body: { heightCm: 175, shoulderCm: 44, chestCm: 96, waistCm: 76 },
    } as const;

    const p65 = calibrateGarmentProportion({
      ...baseInput,
      garment: { garmentLengthCm: 65, garmentShoulderCm: 45, garmentChestCm: 100 },
    });
    const p76 = calibrateGarmentProportion({
      ...baseInput,
      garment: { garmentLengthCm: 76, garmentShoulderCm: 48, garmentChestCm: 118 },
    });

    const base = createOverlayLayer(
      {
        name: "Heavy Tee",
        category: "top",
        rawSrc: "blob:mock-tee",
      },
      [],
    );

    const layer = { ...base, cutoutAspect: 4 / 3 };
    const surface = { width: 900, height: 1200 };
    const box65 = computeEffectiveLayerBox(layer, surface, p65);
    const box76 = computeEffectiveLayerBox(layer, surface, p76);

    expect(box76.height).toBeGreaterThan(box65.height);
    expect(box76.bottom).toBeGreaterThan(box65.bottom);
    expect(box76.width).toBeGreaterThan(box65.width);

    const tweakedBox = computeEffectiveLayerBox(
      {
        ...layer,
        offsetXNorm: 0.05,
        offsetYNorm: -0.02,
        scaleX: 1.15,
        scaleY: 1.2,
      },
      surface,
      p65,
    );
    expect(tweakedBox.width).toBeCloseTo(box65.width * 1.15, 3);
    expect(tweakedBox.height).toBeCloseTo(box65.height * 1.2, 3);
    expect(tweakedBox.centerX).toBeCloseTo(box65.centerX + 0.05, 3);
    expect(tweakedBox.top).toBeCloseTo(box65.top - 0.02, 3);
  });

  it("orders multi-layer garments by zIndex and places outerwear above inner tops", () => {
    const baseTop = createOverlayLayer(
      { name: "Inner Tee", category: "top", rawSrc: "blob:tee" },
      [],
    );
    const jacket = createOverlayLayer(
      { name: "Work Jacket", category: "outerwear", rawSrc: "blob:jacket" },
      [baseTop],
    );
    const trousers = createOverlayLayer(
      { name: "Wide Trousers", category: "bottom", rawSrc: "blob:pants", zIndex: 0 },
      [baseTop, jacket],
    );

    const sorted = sortOverlayLayers([jacket, trousers, baseTop]);
    expect(sorted.map((item) => item.name)).toEqual(["Wide Trousers", "Inner Tee", "Work Jacket"]);

    const surface = { width: 900, height: 1200 };
    const bottomBox = computeBaseLayerBox(trousers, surface);
    const topBox = computeBaseLayerBox(baseTop, surface);
    expect(bottomBox.top).toBeGreaterThan(topBox.top);
  });

  it.each([
    [1000, 1000],
    [1200, 900],
  ])(
    "keeps a %i×%i cutout on a 133×374 portrait and exports identical geometry",
    async (cutoutWidth, cutoutHeight) => {
      const layer = {
        ...createOverlayLayer({ name: "Jacket", category: "outerwear", rawSrc: "cutout" }, []),
        cutoutAspect: cutoutWidth / cutoutHeight,
      };
      const photo = { width: 133, height: 374 };
      const stage = computeContainRect(500, 600, photo.width, photo.height);
      const proportion = calibrateGarmentProportion({
        photo: { imageWidth: photo.width, imageHeight: photo.height },
        anchors: {
          headTopY: 0.06,
          footBottomY: 0.96,
          shoulderY: 0.2,
          shoulderLeftX: 0.33,
          shoulderRightX: 0.67,
        },
        body: { heightCm: 177 },
        garment: { garmentLengthCm: 68, garmentShoulderCm: 48, garmentChestCm: 116 },
      });
      const box = computeEffectiveLayerBox(layer, stage, proportion);
      const displayedAspect = (box.width * stage.width) / (box.height * stage.height);
      expect(Math.abs(displayedAspect / layer.cutoutAspect - 1)).toBeLessThan(0.01);
      expect(box.bottom).toBeCloseTo(proportion.anchor.bottomY, 8);
      expect(box.centerX).toBeCloseTo(proportion.anchor.centerX, 8);
      expect(box.height * stage.height).toBeCloseTo(
        (proportion.anchor.bottomY - proportion.anchor.topY) * stage.height,
        8,
      );
      expect(box.width).toBeGreaterThan(proportion.anchor.rightX - proportion.anchor.leftX);

      const drawImage = vi.fn();
      class ImageStub {
        naturalWidth = 0;
        naturalHeight = 0;
        onload?: () => void;
        set src(value: string) {
          this.naturalWidth = value === "subject" ? photo.width : cutoutWidth;
          this.naturalHeight = value === "subject" ? photo.height : cutoutHeight;
          this.onload?.();
        }
      }
      const png = new Blob(["test"], { type: "image/png" });
      vi.stubGlobal("Image", ImageStub);
      vi.stubGlobal("document", {
        createElement: () => ({
          getContext: () => ({ drawImage, save: () => undefined, restore: () => undefined }),
          toBlob: (callback: (blob: Blob) => void) => callback(png),
        }),
      });
      try {
        expect(await exportVisualGuideBlob("subject", photo, [layer], proportion)).toBe(png);
        const [, left, top, width, height] = drawImage.mock.calls[1] ?? [];
        expect(left / photo.width).toBeCloseTo(box.left, 8);
        expect(top / photo.height).toBeCloseTo(box.top, 8);
        expect(width / photo.width).toBeCloseTo(box.width, 8);
        expect(height / photo.height).toBeCloseTo(box.height, 8);
        expect(width / height).toBeCloseTo(layer.cutoutAspect, 8);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("keeps equal scale at the limits and changes only one axis with Shift", () => {
    expect(resizeOverlayLayer(1, 1, 0.5, 0.2, false)).toEqual({ scaleX: 1.5, scaleY: 1.5 });
    expect(resizeOverlayLayer(1, 1, 0.5, 0.2, true)).toEqual({ scaleX: 1.5, scaleY: 1 });
    expect(resizeOverlayLayer(1, 1, 0.2, -0.5, true)).toEqual({ scaleX: 1, scaleY: 0.5 });
    expect(resizeOverlayLayer(1, 1, 8, 2, false)).toEqual({ scaleX: 2.4, scaleY: 2.4 });
  });

  it("round-trips drag payload and forwards visualGuideMode / visualGuideAssetId in Stage 1 payload", () => {
    const encoded = encodeOverlayDragPayload({
      itemId: "wardrobe-1",
      name: "Work Overshirt",
      category: "outerwear",
      rawSrc: "/api/assets/g-1",
      garmentLengthCm: 72,
      garmentChestCm: 114,
      selectedSize: "L",
    });
    const decoded = parseOverlayDragPayload(encoded);
    expect(decoded?.itemId).toBe("wardrobe-1");
    expect(decoded?.garmentLengthCm).toBe(72);

    const compositePayload = buildStudioApparelPayload({
      subjectAssetId: "subj-1",
      garmentAssetId: "garm-1",
      garmentRefRole: "garment",
      garmentLengthCm: 72,
      garmentShoulderCm: 47,
      garmentChestCm: 114,
      visualGuideMode: "client_composite",
      visualGuideAssetId: "guide-png-1",
    });
    expect(compositePayload.visualGuideMode).toBe("client_composite");
    expect(compositePayload.visualGuideAssetId).toBe("guide-png-1");

    const autoPayload = buildStudioApparelPayload({
      subjectAssetId: "subj-1",
      garmentAssetId: "garm-1",
      garmentRefRole: "garment",
      garmentLengthCm: 72,
      garmentShoulderCm: 47,
      garmentChestCm: 114,
      visualGuideMode: "auto_server",
    });
    expect(autoPayload.visualGuideMode).toBe("auto_server");
    expect(autoPayload.visualGuideAssetId).toBeUndefined();
  });
});
