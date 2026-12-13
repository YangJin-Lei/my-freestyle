import { type DragEvent, type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  assetUrl,
  callCapability,
  deleteWardrobeItem,
  estimatePreview,
  generatePreview,
  getPreviewStatus,
  listWardrobeItems,
  type MirrorPreviewStatus,
  messageOf,
  type PreviewEstimate,
  type PreviewProportionPayload,
  type ProfileView,
  uploadAsset,
  upsertWardrobeItem,
  upsertWardrobeOutfit,
  type WardrobeItem,
} from "../../api";
import { CategoryIcon } from "../../components/icons";
import { PhotoUpload } from "../../components/PhotoUpload";
import { PreviewImage } from "../../components/PreviewImage";
import {
  type FramingMode,
  type GarmentOverlayBox,
  type MirrorBodyMetrics,
  ProportionMirrorCanvas,
} from "../../components/ProportionMirrorCanvas";
import { composeMirrorComposite, composeOutfitPreview } from "../../lib/composeImage";
import type { ItemRecord, OutfitItem, OutfitRecord } from "../../lib/db";
import {
  OUTFIT_CATEGORIES,
  OUTFIT_CATEGORY_LABEL,
  OUTFIT_CATEGORY_ORDER,
  type OutfitCategoryId,
} from "../../lib/outfitCategories";
import {
  DEFAULT_FULL_BODY_KEY,
  deleteItem as deleteLegacyItem,
  getSetting,
  listItems as listLegacyItems,
  saveItem as saveLegacyItem,
  saveOutfit as saveLegacyOutfit,
  savePhoto,
} from "../../lib/photoStore";
import { saveGeneratedImage, uploadPhotoAsset } from "../../lib/preview";
import type { BodyPhotoAnchors, GarmentMetricsInput, ProportionResult } from "../../lib/proportion";
import { usePhotoUrl } from "../../lib/useObjectUrl";

interface Layer {
  id: string;
  itemId: string;
  x: number;
  y: number;
  widthRatio?: number;
  heightRatio?: number;
}

interface UnifiedItem {
  readonly id: string;
  readonly category: string;
  readonly name: string;
  readonly assetId?: string;
  readonly legacyPhotoId?: string;
  readonly brand?: string;
  readonly measurements?: WardrobeItem["measurements"];
}

const UPPER_GARMENT_CATEGORIES = new Set<string>(["top", "outerwear", "dress", "apparel"]);

function positiveOr(raw: string, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function fromWardrobeItem(item: WardrobeItem): UnifiedItem {
  return {
    id: item.id,
    category: item.category,
    name: item.title,
    assetId: item.assetId,
    brand: item.brand,
    measurements: item.measurements,
  };
}

function fromLegacyItem(item: ItemRecord): UnifiedItem {
  return {
    id: item.id,
    category: item.category,
    name: item.name,
    legacyPhotoId: item.photoId,
  };
}

function LayerView(props: { layer: Layer; item?: UnifiedItem; onRemove: () => void }) {
  const localUrl = usePhotoUrl(props.item?.legacyPhotoId);
  const url = localUrl ?? (props.item?.assetId ? assetUrl(props.item.assetId) : undefined);
  return (
    <button
      type="button"
      className={url ? "canvas-layer with-photo" : "canvas-layer"}
      style={{ left: `${props.layer.x * 100}%`, top: `${props.layer.y * 100}%` }}
      title={`${props.item?.name ?? "物品"}（点击移除）`}
      onClick={props.onRemove}
    >
      {url ? <img src={url} alt={props.item?.name ?? "物品"} /> : null}
      {!url && <span>{props.item?.name ?? "物品"}</span>}
    </button>
  );
}

function formatEstimateText(estimate: PreviewEstimate | undefined, status?: MirrorPreviewStatus) {
  if (estimate) {
    if (!estimate.configured) {
      return "未配置生图服务（仅本地示意）";
    }
    if (estimate.cacheHit) {
      return "命中本地缓存 · 免费复用（$0）";
    }
    if (estimate.estimatedCostUsd) {
      const { min, max } = estimate.estimatedCostUsd;
      const range = min === max ? `$${min.toFixed(3)}` : `$${min.toFixed(3)} ~ $${max.toFixed(3)}`;
      return `预估费用 ${range} USD${estimate.pricingNote ? ` · ${estimate.pricingNote}` : ""}`;
    }
  }
  if (status?.configured && status.estimatedCostUsd) {
    const { min, max } = status.estimatedCostUsd;
    const range = min === max ? `$${min.toFixed(3)}` : `$${min.toFixed(3)} ~ $${max.toFixed(3)}`;
    return `参考单价 ${range} USD${status.pricingNote ? ` · ${status.pricingNote}` : ""}`;
  }
  return undefined;
}

export function OutfitPage() {
  const [backgroundPhotoId, setBackgroundPhotoId] = useState<string>();
  const [items, setItems] = useState<UnifiedItem[]>([]);
  const [legacyItems, setLegacyItems] = useState<ItemRecord[]>([]);
  const [backendAvailable, setBackendAvailable] = useState(true);
  const [migrating, setMigrating] = useState(false);

  const [layers, setLayers] = useState<Layer[]>([]);
  const [category, setCategory] = useState<OutfitCategoryId>("top");
  const [name, setName] = useState("");
  const [itemPhotoId, setItemPhotoId] = useState<string>();
  const [lookName, setLookName] = useState("");
  const [generatedId, setGeneratedId] = useState<string>();
  const [generatedAssetId, setGeneratedAssetId] = useState<string>();
  const [lastCompositeAssetId, setLastCompositeAssetId] = useState<string>();
  const [previewStatus, setPreviewStatus] = useState<MirrorPreviewStatus>();
  const [estimate, setEstimate] = useState<PreviewEstimate>();
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [saving, setSaving] = useState(false);

  const [bodyMetrics, setBodyMetrics] = useState<MirrorBodyMetrics>();
  const [garmentLengthText, setGarmentLengthText] = useState("66");
  const [garmentShoulderText, setGarmentShoulderText] = useState("45");
  const [garmentChestText, setGarmentChestText] = useState("106");
  const [lockProportion, setLockProportion] = useState(true);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [proportion, setProportion] = useState<ProportionResult>();
  const [photoSize, setPhotoSize] = useState<{ readonly width: number; readonly height: number }>();
  const [anchors, setAnchors] = useState<BodyPhotoAnchors>({});

  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  useEffect(() => {
    let cancelled = false;
    void getSetting(DEFAULT_FULL_BODY_KEY)
      .then((id) => {
        if (!cancelled) {
          setBackgroundPhotoId(id);
        }
      })
      .catch(() => undefined);
    callCapability<ProfileView>("profile.get", { domains: ["body"] })
      .then((profile) => {
        if (!cancelled) {
          setBodyMetrics(profile.body);
        }
      })
      .catch(() => undefined);
    Promise.all([
      listWardrobeItems()
        .then((result) => ({ ok: true as const, items: result.items.map(fromWardrobeItem) }))
        .catch(() => ({ ok: false as const, items: [] as UnifiedItem[] })),
      listLegacyItems().catch(() => [] as ItemRecord[]),
    ]).then(([remote, local]) => {
      if (cancelled) {
        return;
      }
      setBackendAvailable(remote.ok);
      if (remote.ok) {
        setItems(remote.items);
        const remoteIds = new Set(remote.items.map((item) => item.id));
        setLegacyItems(local.filter((record) => !remoteIds.has(record.id)));
      } else {
        setItems(local.map(fromLegacyItem));
        setLegacyItems([]);
      }
    });
    getPreviewStatus()
      .then((value) => {
        if (!cancelled) {
          setPreviewStatus(value);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const invalidateGenerated = () => {
    setGeneratedId(undefined);
    setGeneratedAssetId(undefined);
    setLastCompositeAssetId(undefined);
    setEstimate(undefined);
    setNotice("");
  };

  const garmentMetrics = useMemo<GarmentMetricsInput>(
    () => ({
      garmentLengthCm: positiveOr(garmentLengthText, 66),
      garmentShoulderCm: positiveOr(garmentShoulderText, 45),
      garmentChestCm: positiveOr(garmentChestText, 106),
    }),
    [garmentLengthText, garmentShoulderText, garmentChestText],
  );

  const primaryUpperLayer = useMemo(
    () =>
      layers.find((layer) => {
        const item = itemById.get(layer.itemId);
        return item ? UPPER_GARMENT_CATEGORIES.has(item.category) : false;
      }),
    [layers, itemById],
  );

  const primaryOverlay = useMemo<GarmentOverlayBox | undefined>(() => {
    if (!primaryUpperLayer) {
      return undefined;
    }
    const item = itemById.get(primaryUpperLayer.itemId);
    const widthRatio =
      lockProportion && proportion
        ? proportion.overlayWidthRatio
        : (primaryUpperLayer.widthRatio ?? 0.36);
    const heightRatio =
      lockProportion && proportion
        ? proportion.overlayHeightRatio
        : (primaryUpperLayer.heightRatio ?? 0.32);
    return {
      photoId: item?.legacyPhotoId,
      assetId: item?.assetId,
      label: item?.name ?? "上衣",
      centerX: primaryUpperLayer.x,
      topY: primaryUpperLayer.y,
      widthRatio,
      heightRatio,
    };
  }, [primaryUpperLayer, itemById, lockProportion, proportion]);

  const handleProportionState = useCallback(
    (state: {
      readonly proportion?: ProportionResult;
      readonly photoSize?: { readonly width: number; readonly height: number };
      readonly anchors: BodyPhotoAnchors;
      readonly framing: FramingMode;
    }) => {
      setProportion(state.proportion);
      setPhotoSize(state.photoSize);
      setAnchors(state.anchors);
      setEstimate(undefined);
    },
    [],
  );

  const migrateLegacyItems = async () => {
    if (legacyItems.length === 0) {
      return;
    }
    setMigrating(true);
    setStatus("");
    try {
      const migrated: UnifiedItem[] = [];
      for (const legacy of legacyItems) {
        const assetId = legacy.photoId ? await uploadPhotoAsset(legacy.photoId) : undefined;
        const saved = await upsertWardrobeItem({
          id: legacy.id,
          category: legacy.category,
          title: legacy.name,
          assetId,
          measurements: {},
          tags: [],
        });
        await deleteLegacyItem(legacy.id).catch(() => undefined);
        migrated.push(fromWardrobeItem(saved));
      }
      setItems((previous) => {
        const existingIds = new Set(previous.map((item) => item.id));
        return [...migrated.filter((item) => !existingIds.has(item.id)), ...previous];
      });
      setLegacyItems([]);
      setNotice(`已同步 ${migrated.length} 件历史单品到后端衣橱。`);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setMigrating(false);
    }
  };

  const addItem = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setStatus("请填写物品名称");
      return;
    }
    try {
      if (backendAvailable) {
        const assetId = itemPhotoId ? await uploadPhotoAsset(itemPhotoId) : undefined;
        const saved = await upsertWardrobeItem({
          category,
          title: trimmed,
          assetId,
          measurements: {},
          tags: [],
        });
        setItems((previous) => [fromWardrobeItem(saved), ...previous]);
      } else {
        const record: ItemRecord = {
          id: crypto.randomUUID(),
          category,
          name: trimmed,
          photoId: itemPhotoId,
          createdAt: new Date().toISOString(),
        };
        await saveLegacyItem(record);
        setItems((previous) => [fromLegacyItem(record), ...previous]);
      }
      setName("");
      setItemPhotoId(undefined);
      setStatus("");
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  const removeItem = async (itemId: string) => {
    try {
      if (backendAvailable) {
        await deleteWardrobeItem(itemId);
      } else {
        await deleteLegacyItem(itemId);
      }
      setItems((previous) => previous.filter((item) => item.id !== itemId));
      setLayers((previous) => previous.filter((layer) => layer.itemId !== itemId));
      invalidateGenerated();
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  const addLayer = (itemId: string, x?: number, y?: number) => {
    const item = itemById.get(itemId);
    const isUpper = item ? UPPER_GARMENT_CATEGORIES.has(item.category) : false;
    if (isUpper && item?.measurements) {
      if (item.measurements.lengthCm) {
        setGarmentLengthText(String(item.measurements.lengthCm));
      }
      if (item.measurements.shoulderWidthCm) {
        setGarmentShoulderText(String(item.measurements.shoulderWidthCm));
      }
      if (item.measurements.chestCm) {
        setGarmentChestText(String(item.measurements.chestCm));
      }
    }
    const defaultX = isUpper && proportion ? proportion.anchor.centerX : 0.5;
    const defaultY = isUpper && proportion ? proportion.anchor.topY : 0.5;
    setLayers((previous) => [
      ...previous,
      {
        id: crypto.randomUUID(),
        itemId,
        x: x ?? defaultX,
        y: y ?? defaultY,
        widthRatio: isUpper && proportion ? proportion.overlayWidthRatio : undefined,
        heightRatio: isUpper && proportion ? proportion.overlayHeightRatio : undefined,
      },
    ]);
    invalidateGenerated();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!backgroundPhotoId) {
      return;
    }
    const itemId =
      event.dataTransfer.getData("application/x-wardrobe-item") ||
      event.dataTransfer.getData("text/plain");
    if (!itemId || !itemById.has(itemId)) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
    const y = Math.min(Math.max((event.clientY - rect.top) / rect.height, 0), 1);
    addLayer(itemId, x, y);
  };

  const removeLayer = (layerId: string) => {
    setLayers((previous) => previous.filter((layer) => layer.id !== layerId));
    invalidateGenerated();
  };

  const changeBackground = (photoId: string | undefined) => {
    setBackgroundPhotoId(photoId);
    invalidateGenerated();
  };

  const selectedItems = useMemo(() => {
    const ids = [...new Set(layers.map((layer) => layer.itemId))];
    return ids
      .map((id) => itemById.get(id))
      .filter((item): item is UnifiedItem => item !== undefined);
  }, [layers, itemById]);

  const exportCompositeBlob = async (photoId: string) => {
    const compositeLayers = layers.map((layer) => {
      const item = itemById.get(layer.itemId);
      if (primaryUpperLayer?.id === layer.id && primaryOverlay) {
        return primaryOverlay;
      }
      return {
        photoId: item?.legacyPhotoId,
        assetId: item?.assetId,
        label: item?.name ?? "物品",
        centerX: layer.x,
        topY: Math.max(0, layer.y - 0.08),
        widthRatio: 0.16,
        heightRatio: 0.16,
      };
    });

    return await composeMirrorComposite({
      backgroundPhotoId: photoId,
      targetWidth: photoSize?.width,
      targetHeight: photoSize?.height,
      layers: compositeLayers,
    });
  };

  const prepareCompositeAndAssets = async () => {
    if (!backgroundPhotoId) {
      throw new Error("请先选择全身照片");
    }
    const subjectAssetId = await uploadPhotoAsset(backgroundPhotoId);
    if (!subjectAssetId) {
      throw new Error("全身照片读取失败");
    }
    const referenceAssetIds: string[] = [];
    const seenAssets = new Set<string>();
    for (const item of selectedItems) {
      let assetId = item.assetId;
      if (!assetId && item.legacyPhotoId) {
        assetId = await uploadPhotoAsset(item.legacyPhotoId);
      }
      if (assetId && !seenAssets.has(assetId)) {
        seenAssets.add(assetId);
        referenceAssetIds.push(assetId);
      }
    }

    const compositeBlob = await exportCompositeBlob(backgroundPhotoId);
    const compositeAsset = await uploadAsset(compositeBlob, "outfit-composite.jpg");
    setLastCompositeAssetId(compositeAsset.id);
    return {
      subjectAssetId,
      referenceAssetIds,
      compositeAssetId: compositeAsset.id,
    };
  };

  const checkEstimate = async () => {
    if (!backgroundPhotoId) {
      setStatus("请先选择全身照片");
      return;
    }
    if (layers.length === 0) {
      setStatus("请先添加至少一件物品");
      return;
    }
    setEstimating(true);
    setStatus("");
    try {
      const uploaded = await prepareCompositeAndAssets();
      const nextEstimate = await estimatePreview({
        scene: "outfit",
        subjectAssetId: uploaded.subjectAssetId,
        referenceAssetIds: uploaded.referenceAssetIds,
        compositeAssetId: uploaded.compositeAssetId,
        hasCompositeBase: true,
        itemNames: selectedItems.map((item) => item.name),
        itemCategories: selectedItems.map(
          (item) => OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category,
        ),
        notes: lookName.trim() || undefined,
        proportion: proportion as PreviewProportionPayload | undefined,
        width: photoSize?.width,
        height: photoSize?.height,
        forceRefresh,
      });
      setEstimate(nextEstimate);
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setEstimating(false);
    }
  };

  const composePlaceholder = async (photoId: string) => {
    const blob = await composeOutfitPreview({
      title: "整套搭配示意",
      note: proportion?.hemPlacementDescription ?? "示意图（占位）：本地合成",
      backgroundPhotoId: photoId,
      layers: layers.map((layer) => {
        const item = itemById.get(layer.itemId);
        return {
          photoId: item?.legacyPhotoId,
          assetId: item?.assetId,
          label: item?.name ?? "物品",
          x: layer.x,
          y: layer.y,
        };
      }),
    });
    setGeneratedId(await savePhoto(blob, "generated"));
  };

  const generate = async () => {
    if (!backgroundPhotoId) {
      setStatus("请先选择全身照片");
      return;
    }
    if (layers.length === 0) {
      setStatus("请先添加至少一件物品");
      return;
    }
    setPending(true);
    setStatus("");
    setNotice("");
    try {
      let generated = false;

      if (previewStatus?.configured) {
        const uploaded = await prepareCompositeAndAssets();
        const basePayload = {
          scene: "outfit" as const,
          subjectAssetId: uploaded.subjectAssetId,
          referenceAssetIds: uploaded.referenceAssetIds,
          compositeAssetId: uploaded.compositeAssetId,
          hasCompositeBase: true,
          itemNames: selectedItems.map((item) => item.name),
          itemCategories: selectedItems.map(
            (item) => OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category,
          ),
          notes: lookName.trim() || undefined,
          proportion: proportion as PreviewProportionPayload | undefined,
          width: photoSize?.width,
          height: photoSize?.height,
          forceRefresh,
        };

        const preflight = await estimatePreview(basePayload);
        setEstimate(preflight);

        const confirmMessage =
          preflight.cacheHit && !forceRefresh
            ? "命中本地 Spec 缓存，本次将免费复用（$0，不产生外部扣费）。确认继续？"
            : preflight.estimatedCostUsd
              ? `预估本次生图费用 $${preflight.estimatedCostUsd.min.toFixed(3)} ~ $${preflight.estimatedCostUsd.max.toFixed(3)} USD（${preflight.resolution.width}×${preflight.resolution.height}）。确认调用生图服务？`
              : undefined;

        const result = await generatePreview(basePayload, { confirmMessage });

        if (result.status === "succeeded") {
          setGeneratedAssetId(result.assetId);
          setGeneratedId(await saveGeneratedImage(result.url));
          setNotice(
            result.cached
              ? `已免费复用本地缓存（${result.label ?? result.provider}）`
              : `已由 ${result.label ?? result.provider} 生成`,
          );
          generated = true;
        } else if (result.status === "failed") {
          setStatus(`真实合成失败：${result.message}`);
        } else {
          setNotice("未配置生图服务，已生成本地占位。");
        }
      } else if (previewStatus) {
        setNotice("未配置生图服务，已生成本地占位。");
      }

      if (!generated && previewStatus?.configured !== true) {
        await composePlaceholder(backgroundPhotoId);
      }
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  const save = async () => {
    if (!backgroundPhotoId) {
      setStatus("请先选择全身照片");
      return;
    }
    if (!generatedId && !generatedAssetId) {
      setStatus("请先生成整套示意");
      return;
    }
    if (layers.length === 0) {
      setStatus("请先添加至少一件物品");
      return;
    }

    setSaving(true);
    setStatus("");
    try {
      const outfitTitle = lookName.trim() || `搭配 ${new Date().toLocaleDateString("zh-CN")}`;
      if (backendAvailable) {
        const personAssetId = await uploadPhotoAsset(backgroundPhotoId);
        const compositeAssetId =
          lastCompositeAssetId ??
          (await uploadAsset(await exportCompositeBlob(backgroundPhotoId), "outfit-composite.jpg"))
            .id;
        const previewAssetId =
          generatedAssetId ?? (generatedId ? await uploadPhotoAsset(generatedId) : undefined);

        await upsertWardrobeOutfit({
          name: outfitTitle,
          scene: "outfit",
          personAssetId,
          calibration: proportion
            ? {
                personHeightCm: bodyMetrics?.heightCm,
                shoulderWidthCm: bodyMetrics?.shoulderWidthCm,
                pixelsPerCm: proportion.pxPerCmY,
                topAnchor:
                  anchors.headTopY !== undefined ? { x: 0.5, y: anchors.headTopY } : undefined,
                bottomAnchor:
                  anchors.footBottomY !== undefined
                    ? { x: 0.5, y: anchors.footBottomY }
                    : undefined,
                shoulderLeft:
                  anchors.shoulderLeftX !== undefined
                    ? { x: anchors.shoulderLeftX, y: anchors.shoulderY ?? 0.2 }
                    : undefined,
                shoulderRight:
                  anchors.shoulderRightX !== undefined
                    ? { x: anchors.shoulderRightX, y: anchors.shoulderY ?? 0.2 }
                    : undefined,
              }
            : undefined,
          layers: layers.map((layer, index) => ({
            id: layer.id,
            itemId: layer.itemId,
            x: layer.x,
            y: layer.y,
            widthRatio:
              primaryUpperLayer?.id === layer.id && primaryOverlay
                ? primaryOverlay.widthRatio
                : layer.widthRatio,
            heightRatio:
              primaryUpperLayer?.id === layer.id && primaryOverlay
                ? primaryOverlay.heightRatio
                : layer.heightRatio,
            zIndex: index,
          })),
          compositeAssetId,
          previewAssetId,
          itemIds: selectedItems.map((item) => item.id),
          notes: proportion?.hemPlacementDescription,
        });
        setNotice("方案已保存至后端衣橱，可在「保存配置」查看。");
        return;
      }

      if (!generatedId) {
        throw new Error("请先生成整套示意");
      }
      const snapshot = new Map<string, OutfitItem>();
      for (const layer of layers) {
        const item = itemById.get(layer.itemId);
        if (item) {
          snapshot.set(item.id, {
            id: item.id,
            category: item.category,
            name: item.name,
            photoId: item.legacyPhotoId,
          });
        }
      }
      const outfit: OutfitRecord = {
        id: crypto.randomUUID(),
        name: outfitTitle,
        backgroundPhotoId,
        layers: layers.map((layer) => ({ itemId: layer.itemId, x: layer.x, y: layer.y })),
        items: [...snapshot.values()],
        imageId: generatedId,
        createdAt: new Date().toISOString(),
      };
      await saveLegacyOutfit(outfit);
      setNotice("配置已保存，可在「保存配置」查看。");
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  const secondaryLayers = [...layers]
    .filter((layer) => layer.id !== primaryUpperLayer?.id)
    .sort((left, right) => {
      const leftCategory = itemById.get(left.itemId)?.category ?? "";
      const rightCategory = itemById.get(right.itemId)?.category ?? "";
      return (
        (OUTFIT_CATEGORY_ORDER.get(leftCategory) ?? 99) -
        (OUTFIT_CATEGORY_ORDER.get(rightCategory) ?? 99)
      );
    });

  const groups = OUTFIT_CATEGORIES.map((entry) => ({
    category: entry,
    items: items.filter((item) => item.category === entry.id),
  })).filter((group) => group.items.length > 0);
  const knownCategories = new Set<string>(OUTFIT_CATEGORIES.map((entry) => entry.id));
  const extraItems = items.filter((item) => !knownCategories.has(item.category));
  const estimateSummary = formatEstimateText(estimate, previewStatus);

  const renderPaletteItem = (item: UnifiedItem) => (
    <li
      key={item.id}
      className="palette-item"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("application/x-wardrobe-item", item.id);
        event.dataTransfer.setData("text/plain", item.id);
        event.dataTransfer.effectAllowed = "copy";
      }}
    >
      <span className="palette-text">
        <span className="palette-name">
          <CategoryIcon name={item.category} size={14} />
          {item.name}
        </span>
        <span className="palette-meta">
          {OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category}
          {item.brand ? ` · ${item.brand}` : ""}
          {item.measurements?.lengthCm ? ` · ${item.measurements.lengthCm}cm` : ""}
        </span>
      </span>
      <span className="palette-actions">
        <button type="button" className="link-button" onClick={() => addLayer(item.id)}>
          添加
        </button>
        <button type="button" className="link-button" onClick={() => void removeItem(item.id)}>
          删除
        </button>
      </span>
    </li>
  );

  return (
    <section className="section">
      <h2>综合搭配 · 线上镜子</h2>

      {legacyItems.length > 0 && (
        <div className="migration-banner">
          <span>检测到 {legacyItems.length} 件旧版浏览器本地单品</span>
          <button
            type="button"
            className="button secondary"
            onClick={() => void migrateLegacyItems()}
            disabled={migrating}
          >
            {migrating ? "导入中…" : "导入到后端衣橱"}
          </button>
        </div>
      )}

      <div className="outfit-layout">
        <div className="outfit-palette">
          <h3>选择物品</h3>
          <div className="category-grid">
            {OUTFIT_CATEGORIES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={category === entry.id ? "category-tile active" : "category-tile"}
                onClick={() => setCategory(entry.id)}
              >
                <CategoryIcon name={entry.id} size={18} />
                <span>{entry.label}</span>
              </button>
            ))}
          </div>

          <form className="item-form" onSubmit={(event) => void addItem(event)}>
            <div className="item-form-title">
              <CategoryIcon name={category} size={16} />
              <span>{OUTFIT_CATEGORY_LABEL.get(category)}</span>
            </div>
            <input
              type="text"
              value={name}
              placeholder="物品名称"
              onChange={(event) => setName(event.target.value)}
            />
            <PhotoUpload compact label="物品照片" photoId={itemPhotoId} onChange={setItemPhotoId} />
            <button type="submit" className="button secondary">
              添加物品
            </button>
          </form>

          {items.length === 0 ? (
            <p className="empty">还没有物品，先选择品类并添加。</p>
          ) : (
            <>
              {groups.map((group) => (
                <div className="palette-group" key={group.category.id}>
                  <h4>{group.category.label}</h4>
                  <ul className="palette-list">{group.items.map(renderPaletteItem)}</ul>
                </div>
              ))}
              {extraItems.length > 0 && (
                <div className="palette-group">
                  <h4>其他</h4>
                  <ul className="palette-list">{extraItems.map(renderPaletteItem)}</ul>
                </div>
              )}
            </>
          )}
        </div>

        <div className="outfit-stage">
          <h3>全身画布</h3>
          <PhotoUpload
            compact
            label="全身照片"
            photoId={backgroundPhotoId}
            onChange={changeBackground}
          />

          <div className="mirror-metrics-row">
            <label className="inline-field">
              <span>上衣长 (cm)</span>
              <input
                type="number"
                min="20"
                max="180"
                step="0.5"
                value={garmentLengthText}
                onChange={(event) => setGarmentLengthText(event.target.value)}
              />
            </label>
            <label className="inline-field">
              <span>肩宽 (cm)</span>
              <input
                type="number"
                min="25"
                max="80"
                step="0.5"
                value={garmentShoulderText}
                onChange={(event) => setGarmentShoulderText(event.target.value)}
              />
            </label>
            <label className="inline-field">
              <span>胸围 (cm)</span>
              <input
                type="number"
                min="60"
                max="180"
                step="0.5"
                value={garmentChestText}
                onChange={(event) => setGarmentChestText(event.target.value)}
              />
            </label>
          </div>

          <ProportionMirrorCanvas
            photoId={backgroundPhotoId}
            emptyText="请先选择全身照片（支持拖入右侧衣物）"
            bodyMetrics={bodyMetrics}
            garmentMetrics={garmentMetrics}
            lockProportion={lockProportion}
            onLockProportionChange={setLockProportion}
            garmentOverlay={primaryOverlay}
            onGarmentOverlayChange={(next) => {
              if (!primaryUpperLayer) {
                return;
              }
              setLayers((previous) =>
                previous.map((layer) =>
                  layer.id === primaryUpperLayer.id
                    ? {
                        ...layer,
                        x: next.centerX,
                        y: next.topY,
                        widthRatio: next.widthRatio,
                        heightRatio: next.heightRatio,
                      }
                    : layer,
                ),
              );
              invalidateGenerated();
            }}
            onProportionState={handleProportionState}
            onDragOver={(event) => {
              if (backgroundPhotoId) {
                event.preventDefault();
              }
            }}
            onDrop={handleDrop}
            extraLayers={secondaryLayers.map((layer) => (
              <LayerView
                key={layer.id}
                layer={layer}
                item={itemById.get(layer.itemId)}
                onRemove={() => removeLayer(layer.id)}
              />
            ))}
          />

          {primaryUpperLayer && (
            <p className="hint">
              已选上衣图层可通过上方画布拖拽定位；
              <button
                type="button"
                className="link-button"
                onClick={() => removeLayer(primaryUpperLayer.id)}
              >
                移除该上衣图层
              </button>
            </p>
          )}

          <div className="actions mirror-actions">
            <button
              type="button"
              className="button"
              onClick={() => void generate()}
              disabled={pending}
            >
              {pending ? "生成中…" : "生成整套示意"}
            </button>
            {previewStatus?.configured && (
              <button
                type="button"
                className="button secondary"
                onClick={() => void checkEstimate()}
                disabled={estimating || pending}
              >
                {estimating ? "估算中…" : "预估费用与缓存"}
              </button>
            )}
            <label className="mirror-toggle">
              <input
                type="checkbox"
                checked={forceRefresh}
                onChange={(event) => {
                  setForceRefresh(event.target.checked);
                  setEstimate(undefined);
                }}
              />
              <span>强制重新生成</span>
            </label>
            {estimateSummary && (
              <span className={estimate?.cacheHit ? "estimate-pill cached" : "estimate-pill"}>
                {estimateSummary}
              </span>
            )}
          </div>

          {status && <p className="error">{status}</p>}
          {notice && <p className="notice">{notice}</p>}

          <PreviewImage photoId={generatedId} assetId={generatedAssetId} alt="整套搭配示意" />

          <div className="save-row">
            <input
              type="text"
              value={lookName}
              placeholder="配置名称（可选）"
              onChange={(event) => setLookName(event.target.value)}
            />
            <button
              type="button"
              className="button secondary"
              onClick={() => void save()}
              disabled={saving}
            >
              {saving ? "保存中…" : "保存配置"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
