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
  type OutfitItemInput,
  type OutfitItemLayout,
  type PreviewEstimate,
  type PreviewProportionPayload,
  type ProfileView,
  type ReferenceRoleEntry,
  uploadAsset,
  upsertWardrobeItem,
  upsertWardrobeOutfit,
  type WardrobeItem,
  type WardrobeMeasurements,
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
  DEFAULT_PORTRAIT_KEY,
  deleteItem as deleteLegacyItem,
  getSetting,
  listItems as listLegacyItems,
  saveItem as saveLegacyItem,
  saveOutfit as saveLegacyOutfit,
  savePhoto,
} from "../../lib/photoStore";
import {
  formatConfirmEstimateMessage,
  formatEstimateBadgeText,
  formatPreviewFailureMessage,
  saveGeneratedImage,
  uploadPhotoAsset,
} from "../../lib/preview";
import type { BodyPhotoAnchors, GarmentMetricsInput, ProportionResult } from "../../lib/proportion";
import { usePhotoUrl } from "../../lib/useObjectUrl";

interface Layer {
  id: string;
  itemId: string;
  x: number;
  y: number;
  widthRatio?: number;
  heightRatio?: number;
  measurements?: WardrobeMeasurements;
}

interface UnifiedItem {
  readonly id: string;
  readonly category: string;
  readonly name: string;
  readonly assetId?: string;
  readonly legacyPhotoId?: string;
  readonly brand?: string;
  readonly measurements?: WardrobeItem["measurements"];
  readonly tags?: readonly string[];
}

const UPPER_GARMENT_CATEGORIES = new Set<string>(["top", "outerwear", "dress", "apparel"]);
const PRIMARY_FILTER_IDS: readonly OutfitCategoryId[] = [
  "top",
  "outerwear",
  "pants",
  "dress",
  "shoes",
  "hair",
];
const PRIMARY_FILTER_SET = new Set<string>(PRIMARY_FILTER_IDS);

function slotForCategory(category: string): string {
  switch (category) {
    case "top":
    case "outerwear":
    case "dress":
    case "shoes":
    case "bag":
    case "bottom":
    case "hair":
      return category;
    case "pants":
      return "bottom";
    case "footwear":
      return "shoes";
    case "apparel":
      return "top";
    default:
      return "accessory";
  }
}

function pickItemMeasurements(
  source: WardrobeMeasurements | undefined,
): OutfitItemInput["measurements"] {
  if (!source) {
    return undefined;
  }
  const picked: { lengthCm?: number; shoulderWidthCm?: number; chestCm?: number } = {};
  if (source.lengthCm !== undefined && Number.isFinite(source.lengthCm) && source.lengthCm > 0) {
    picked.lengthCm = source.lengthCm;
  }
  if (
    source.shoulderWidthCm !== undefined &&
    Number.isFinite(source.shoulderWidthCm) &&
    source.shoulderWidthCm > 0
  ) {
    picked.shoulderWidthCm = source.shoulderWidthCm;
  }
  if (source.chestCm !== undefined && Number.isFinite(source.chestCm) && source.chestCm > 0) {
    picked.chestCm = source.chestCm;
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

function positiveOr(raw: number | undefined, fallback: number): number {
  return raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function fromWardrobeItem(item: WardrobeItem): UnifiedItem {
  return {
    id: item.id,
    category: item.category,
    name: item.title,
    assetId: item.assetId,
    brand: item.brand,
    measurements: item.measurements,
    tags: item.tags,
  };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function inferItemFitAndFabric(item: UnifiedItem): {
  readonly fit?: string;
  readonly fabric?: string;
} {
  const tags = item.tags ?? [];
  let fit: string | undefined;
  let fabric: string | undefined;
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag) continue;
    if (tag === "slim" || tag === "regular" || tag === "oversized") {
      fit = tag;
    } else if (!fabric) {
      fabric = tag;
    }
  }
  return { fit, fabric };
}

function fromLegacyItem(item: ItemRecord): UnifiedItem {
  return {
    id: item.id,
    category: item.category,
    name: item.name,
    legacyPhotoId: item.photoId,
  };
}

function ItemThumb(props: { item?: UnifiedItem; size?: number }) {
  const localUrl = usePhotoUrl(props.item?.legacyPhotoId);
  const url = localUrl ?? (props.item?.assetId ? assetUrl(props.item.assetId) : undefined);
  if (url) {
    return <img src={url} alt={props.item?.name ?? "单品"} className="thumb-img" />;
  }
  return <CategoryIcon name={props.item?.category ?? "accessory"} size={props.size ?? 18} />;
}

function LayerView(props: {
  layer: Layer;
  item?: UnifiedItem;
  selected: boolean;
  onSelect: () => void;
}) {
  const localUrl = usePhotoUrl(props.item?.legacyPhotoId);
  const url = localUrl ?? (props.item?.assetId ? assetUrl(props.item.assetId) : undefined);
  return (
    <button
      type="button"
      className={["canvas-layer", url ? "with-photo" : "", props.selected ? "selected" : ""]
        .filter(Boolean)
        .join(" ")}
      style={{ left: `${props.layer.x * 100}%`, top: `${props.layer.y * 100}%` }}
      title={`${props.item?.name ?? "单品"}（点击选中）`}
      onClick={(event) => {
        event.stopPropagation();
        props.onSelect();
      }}
    >
      {url ? <img src={url} alt={props.item?.name ?? "单品"} /> : null}
      {!url && <span>{props.item?.name ?? "单品"}</span>}
    </button>
  );
}

export function OutfitPage() {
  const [backgroundPhotoId, setBackgroundPhotoId] = useState<string>();
  const [items, setItems] = useState<UnifiedItem[]>([]);
  const [legacyItems, setLegacyItems] = useState<ItemRecord[]>([]);
  const [backendAvailable, setBackendAvailable] = useState(true);
  const [migrating, setMigrating] = useState(false);

  const [layers, setLayers] = useState<Layer[]>([]);
  const [selectedLayerId, setSelectedLayerId] = useState<string>();
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [showMoreCategories, setShowMoreCategories] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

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
  const [effectiveHeightCm, setEffectiveHeightCm] = useState<number>();
  const [lockProportion, setLockProportion] = useState(true);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [proportion, setProportion] = useState<ProportionResult>();
  const [photoSize, setPhotoSize] = useState<{ readonly width: number; readonly height: number }>();
  const [anchors, setAnchors] = useState<BodyPhotoAnchors>({});

  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getSetting(DEFAULT_FULL_BODY_KEY).catch(() => undefined),
      getSetting(DEFAULT_PORTRAIT_KEY).catch(() => undefined),
    ]).then(([fullBody, portrait]) => {
      if (!cancelled) {
        const preferred = fullBody ?? portrait;
        if (preferred) {
          setBackgroundPhotoId((current) => current ?? preferred);
        }
      }
    });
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

  const primaryUpperLayer = useMemo(
    () =>
      layers.find((layer) => {
        const item = itemById.get(layer.itemId);
        return item ? UPPER_GARMENT_CATEGORIES.has(item.category) : false;
      }),
    [layers, itemById],
  );

  const selectedLayer = useMemo(
    () => layers.find((layer) => layer.id === selectedLayerId),
    [layers, selectedLayerId],
  );
  const selectedLayerItem = selectedLayer ? itemById.get(selectedLayer.itemId) : undefined;

  // 主图层固定为首件上衣，比例尺与叠加框统一绑定同一件主上衣，消除“选中层改写主层尺码”错配
  const activeUpperMeasurements = primaryUpperLayer
    ? (primaryUpperLayer.measurements ?? itemById.get(primaryUpperLayer.itemId)?.measurements)
    : undefined;

  const garmentMetrics = useMemo<GarmentMetricsInput>(
    () => ({
      garmentLengthCm: positiveOr(activeUpperMeasurements?.lengthCm, 66),
      garmentShoulderCm: positiveOr(activeUpperMeasurements?.shoulderWidthCm, 45),
      garmentChestCm: positiveOr(activeUpperMeasurements?.chestCm, 106),
      sleeveLengthCm: activeUpperMeasurements?.sleeveLengthCm,
    }),
    [activeUpperMeasurements],
  );

  const primaryOverlay = useMemo<GarmentOverlayBox | undefined>(() => {
    if (!primaryUpperLayer) {
      return undefined;
    }
    const item = itemById.get(primaryUpperLayer.itemId);
    const aligned = lockProportion && proportion;
    return {
      photoId: item?.legacyPhotoId,
      assetId: item?.assetId,
      label: item?.name ?? "上衣",
      centerX: aligned ? proportion.anchor.centerX : clamp01(primaryUpperLayer.x),
      topY: aligned ? proportion.anchor.topY : clamp01(primaryUpperLayer.y),
      widthRatio: aligned ? proportion.overlayWidthRatio : (primaryUpperLayer.widthRatio ?? 0.36),
      heightRatio: aligned
        ? proportion.overlayHeightRatio
        : (primaryUpperLayer.heightRatio ?? 0.32),
    };
  }, [primaryUpperLayer, itemById, lockProportion, proportion]);

  const handleProportionState = useCallback(
    (state: {
      readonly proportion?: ProportionResult;
      readonly photoSize?: { readonly width: number; readonly height: number };
      readonly anchors: BodyPhotoAnchors;
      readonly framing: FramingMode;
      readonly effectiveHeightCm?: number;
    }) => {
      setProportion(state.proportion);
      setPhotoSize(state.photoSize);
      setEffectiveHeightCm(state.effectiveHeightCm);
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
      setShowAddForm(false);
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
      if (selectedLayer && selectedLayer.itemId === itemId) {
        setSelectedLayerId(undefined);
      }
      invalidateGenerated();
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  const defaultPositionForCategory = (cat: string): { x: number; y: number } => {
    if (cat === "hair" || cat === "hat" || cat === "glasses" || cat === "sunglasses") {
      return { x: 0.5, y: 0.16 };
    }
    if (UPPER_GARMENT_CATEGORIES.has(cat)) {
      return {
        x: proportion?.anchor.centerX ?? 0.5,
        y: proportion?.anchor.topY ?? 0.24,
      };
    }
    if (cat === "pants" || cat === "belt") {
      return { x: 0.5, y: 0.54 };
    }
    if (cat === "shoes") {
      return { x: 0.5, y: 0.86 };
    }
    return { x: 0.72, y: 0.5 };
  };

  const addLayer = (itemId: string, x?: number, y?: number) => {
    const item = itemById.get(itemId);
    const isUpper = item ? UPPER_GARMENT_CATEGORIES.has(item.category) : false;
    const pos = defaultPositionForCategory(item?.category ?? "accessory");
    const newId = crypto.randomUUID();
    setLayers((previous) => [
      ...previous,
      {
        id: newId,
        itemId,
        x: x ?? pos.x,
        y: y ?? pos.y,
        widthRatio: isUpper && proportion ? proportion.overlayWidthRatio : undefined,
        heightRatio: isUpper && proportion ? proportion.overlayHeightRatio : undefined,
        measurements: item?.measurements ? { ...item.measurements } : undefined,
      },
    ]);
    setSelectedLayerId(newId);
    invalidateGenerated();
  };

  const updateLayerMeasurements = (layerId: string, patch: Partial<WardrobeMeasurements>) => {
    setLayers((previous) =>
      previous.map((layer) => {
        if (layer.id !== layerId) {
          return layer;
        }
        const base = layer.measurements ?? itemById.get(layer.itemId)?.measurements ?? {};
        return {
          ...layer,
          measurements: { ...base, ...patch },
        };
      }),
    );
    invalidateGenerated();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!backgroundPhotoId) {
      setStatus("请先在画布中选择全身照片，再拖入单品");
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
    if (selectedLayerId === layerId) {
      setSelectedLayerId(undefined);
    }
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

  const resolveLayerLayout = (layer: Layer): OutfitItemLayout => {
    if (primaryUpperLayer?.id === layer.id && primaryOverlay) {
      return {
        centerX: clamp01(primaryOverlay.centerX),
        topY: clamp01(primaryOverlay.topY),
        widthRatio: primaryOverlay.widthRatio,
        heightRatio: primaryOverlay.heightRatio,
      };
    }
    return {
      centerX: clamp01(layer.x),
      topY: clamp01(layer.y),
      widthRatio: layer.widthRatio ?? 0.18,
      heightRatio: layer.heightRatio ?? 0.18,
    };
  };

  const exportCompositeBlob = async (
    photoId: string,
    frozenLayoutByLayerId?: ReadonlyMap<string, OutfitItemLayout>,
  ) => {
    const compositeLayers = layers.map((layer) => {
      const item = itemById.get(layer.itemId);
      const layout = frozenLayoutByLayerId?.get(layer.id) ?? resolveLayerLayout(layer);
      return {
        photoId: item?.legacyPhotoId,
        assetId: item?.assetId,
        label: item?.name ?? "物品",
        centerX: layout.centerX,
        topY: layout.topY,
        widthRatio: layout.widthRatio,
        heightRatio: layout.heightRatio,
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
      throw new Error("请先在画布中选择全身照片");
    }
    const subjectAssetId = await uploadPhotoAsset(backgroundPhotoId);
    if (!subjectAssetId) {
      throw new Error("全身照片读取失败");
    }

    const uploadedLegacyAssetByItemId = new Map<string, string>();
    const referenceAssetIds: string[] = [];
    const seenAssets = new Set<string>();

    for (const item of selectedItems) {
      let assetId = item.assetId;
      if (!assetId && item.legacyPhotoId) {
        assetId = await uploadPhotoAsset(item.legacyPhotoId);
      }
      if (assetId) {
        uploadedLegacyAssetByItemId.set(item.id, assetId);
        if (!seenAssets.has(assetId)) {
          seenAssets.add(assetId);
          referenceAssetIds.push(assetId);
        }
      }
    }

    // 冻结单份布局快照，同时驱动 DOM 定位、合成底图导出与逐件 Prompt 坐标
    const frozenLayoutByLayerId = new Map<string, OutfitItemLayout>();
    for (const layer of layers) {
      frozenLayoutByLayerId.set(layer.id, resolveLayerLayout(layer));
    }

    const compositeBlob = await exportCompositeBlob(backgroundPhotoId, frozenLayoutByLayerId);
    const compositeAsset = await uploadAsset(compositeBlob, "outfit-composite.jpg");
    setLastCompositeAssetId(compositeAsset.id);

    const referenceRoles: ReferenceRoleEntry[] = [
      { assetId: subjectAssetId, role: "subject", label: "本人照" },
      { assetId: compositeAsset.id, role: "composite_base", label: "搭配合成底图" },
    ];
    const seenRoleAssets = new Set<string>([subjectAssetId, compositeAsset.id]);

    const outfitItems: OutfitItemInput[] = layers.flatMap((layer) => {
      const item = itemById.get(layer.itemId);
      if (!item) {
        return [];
      }
      const assetId = item.assetId ?? uploadedLegacyAssetByItemId.get(item.id);
      const slot = slotForCategory(item.category);
      if (assetId && !seenRoleAssets.has(assetId)) {
        seenRoleAssets.add(assetId);
        referenceRoles.push({
          assetId,
          role: "outfit_item",
          label: item.name.trim() || slot,
          slot,
        });
      }
      const effectiveMeasurements = layer.measurements ?? item.measurements;
      const sleeveLengthCm =
        effectiveMeasurements?.sleeveLengthCm !== undefined &&
        Number.isFinite(effectiveMeasurements.sleeveLengthCm) &&
        effectiveMeasurements.sleeveLengthCm > 0
          ? effectiveMeasurements.sleeveLengthCm
          : undefined;
      const { fit, fabric } = inferItemFitAndFabric(item);
      const layout = frozenLayoutByLayerId.get(layer.id) ?? resolveLayerLayout(layer);
      return [
        {
          slot,
          title: item.name.trim() || undefined,
          assetId,
          sleeveLengthCm,
          fit,
          fabric,
          layout,
          measurements: pickItemMeasurements(effectiveMeasurements),
          placement: {
            x: layout.centerX,
            y: layout.topY,
            widthRatio: layout.widthRatio,
            heightRatio: layout.heightRatio,
          },
        },
      ];
    });

    return {
      subjectAssetId,
      referenceAssetIds,
      referenceRoles,
      outfitItems,
      compositeAssetId: compositeAsset.id,
    };
  };

  const buildPreviewPayload = (
    uploaded: Awaited<ReturnType<typeof prepareCompositeAndAssets>>,
  ) => ({
    scene: "outfit" as const,
    subjectAssetId: uploaded.subjectAssetId,
    referenceAssetIds: uploaded.referenceAssetIds,
    referenceRoles: uploaded.referenceRoles,
    outfitItems: uploaded.outfitItems,
    compositeAssetId: uploaded.compositeAssetId,
    hasCompositeBase: true,
    itemNames: selectedItems.map((item) => item.name),
    itemCategories: selectedItems.map(
      (item) => OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category,
    ),
    notes: lookName.trim() || undefined,
    effectiveHeightCm: effectiveHeightCm ?? bodyMetrics?.heightCm,
    proportion: proportion
      ? ({
          ...proportion,
          garmentLengthCm: garmentMetrics.garmentLengthCm,
          ...(garmentMetrics.sleeveLengthCm !== undefined
            ? { sleeveLengthCm: garmentMetrics.sleeveLengthCm }
            : {}),
        } satisfies PreviewProportionPayload)
      : undefined,
    width: photoSize?.width,
    height: photoSize?.height,
    forceRefresh,
  });

  const checkEstimate = async () => {
    if (!backgroundPhotoId) {
      setStatus("请先选择全身照片");
      return;
    }
    if (layers.length === 0) {
      setStatus("请先添加至少一件单品到组合清单");
      return;
    }
    setEstimating(true);
    setStatus("");
    try {
      const uploaded = await prepareCompositeAndAssets();
      const nextEstimate = await estimatePreview(buildPreviewPayload(uploaded));
      setEstimate(nextEstimate);
      if (nextEstimate.error) {
        setStatus(formatPreviewFailureMessage(nextEstimate.message, nextEstimate.error));
      }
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
      setStatus("请先向画布添加至少一件单品");
      return;
    }
    setPending(true);
    setStatus("");
    setNotice("");
    try {
      let generated = false;

      if (previewStatus?.configured) {
        const uploaded = await prepareCompositeAndAssets();
        const basePayload = buildPreviewPayload(uploaded);
        const preflight = await estimatePreview(basePayload);
        setEstimate(preflight);
        if (preflight.error) {
          setStatus(formatPreviewFailureMessage(preflight.message, preflight.error));
          return;
        }

        const confirmMessage = formatConfirmEstimateMessage(
          preflight,
          forceRefresh,
          2 + uploaded.referenceAssetIds.length,
        );

        const result = await generatePreview(basePayload, { confirmMessage });

        if (result.status === "succeeded") {
          setGeneratedAssetId(result.assetId);
          setGeneratedId(await saveGeneratedImage(result.url));
          setNotice(
            result.cached
              ? `已免费复用本地缓存（${result.label ?? result.provider}）`
              : `已由 ${result.label ?? result.provider} 完成 ${uploaded.outfitItems.length} 件组合生图`,
          );
          generated = true;
        } else if (result.status === "failed") {
          setStatus(`真实合成失败：${formatPreviewFailureMessage(result.message, result.error)}`);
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
      setStatus("请先组合生成整套效果");
      return;
    }
    if (layers.length === 0) {
      setStatus("请先添加至少一件单品");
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
        throw new Error("请先组合生成整套效果");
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

  const accessoryCategories = OUTFIT_CATEGORIES.filter(
    (entry) => !PRIMARY_FILTER_SET.has(entry.id),
  );

  const filteredItems = useMemo(() => {
    if (filterCategory === "all") {
      return items;
    }
    if (filterCategory === "accessories_group") {
      return items.filter((item) => !PRIMARY_FILTER_SET.has(item.category));
    }
    return items.filter((item) => item.category === filterCategory);
  }, [items, filterCategory]);

  const estimateSummary = formatEstimateBadgeText(estimate, previewStatus);

  const renderDrawerItem = (item: UnifiedItem) => (
    <li
      key={item.id}
      className="drawer-item"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("application/x-wardrobe-item", item.id);
        event.dataTransfer.setData("text/plain", item.id);
        event.dataTransfer.effectAllowed = "copy";
      }}
    >
      <div className="drawer-thumb">
        <ItemThumb item={item} size={16} />
      </div>
      <div className="drawer-info">
        <span className="drawer-name">{item.name}</span>
        <span className="drawer-meta">
          {OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category}
          {item.brand ? ` · ${item.brand}` : ""}
          {item.measurements?.lengthCm ? ` · ${item.measurements.lengthCm}cm` : ""}
        </span>
      </div>
      <div className="drawer-actions">
        <button type="button" className="button secondary xs-btn" onClick={() => addLayer(item.id)}>
          加入
        </button>
        <button
          type="button"
          className="link-button"
          title="从衣橱删除"
          onClick={() => void removeItem(item.id)}
        >
          删除
        </button>
      </div>
    </li>
  );

  const selectedLayerMeasurements = selectedLayer
    ? (selectedLayer.measurements ?? selectedLayerItem?.measurements)
    : undefined;
  const selectedIsUpper = selectedLayerItem
    ? UPPER_GARMENT_CATEGORIES.has(selectedLayerItem.category)
    : false;

  return (
    <section className="section workbench-page">
      <div className="workbench-head">
        <div>
          <h2>综合搭配 · 组合式穿搭生图</h2>
          <p className="hint">
            从左侧衣橱抽屉点选或拖入单品到全身画布，右侧组合清单同步多图参考与等比合成生图。
          </p>
        </div>
      </div>

      {legacyItems.length > 0 && (
        <div className="migration-banner">
          <span>检测到 {legacyItems.length} 件旧版浏览器本地单品</span>
          <button
            type="button"
            className="button secondary compact-btn"
            onClick={() => void migrateLegacyItems()}
            disabled={migrating}
          >
            {migrating ? "导入中…" : "导入到后端衣橱"}
          </button>
        </div>
      )}

      <div className="outfit-workbench">
        <aside className="panel-card outfit-drawer">
          <div className="panel-card-head">
            <h3>衣橱单品</h3>
            <button
              type="button"
              className="button secondary compact-btn"
              onClick={() => setShowAddForm((prev) => !prev)}
            >
              {showAddForm ? "收起" : "+ 新增单品"}
            </button>
          </div>

          <div className="category-pills">
            <button
              type="button"
              className={filterCategory === "all" ? "pill-btn active" : "pill-btn"}
              onClick={() => setFilterCategory("all")}
            >
              全部 ({items.length})
            </button>
            {PRIMARY_FILTER_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className={filterCategory === id ? "pill-btn active" : "pill-btn"}
                onClick={() => setFilterCategory(id)}
              >
                {OUTFIT_CATEGORY_LABEL.get(id)}
              </button>
            ))}
            <button
              type="button"
              className={
                showMoreCategories || filterCategory === "accessories_group"
                  ? "pill-btn active"
                  : "pill-btn"
              }
              onClick={() => setShowMoreCategories((prev) => !prev)}
            >
              {showMoreCategories ? "收起配饰" : "配饰 ▾"}
            </button>
          </div>

          {showMoreCategories && (
            <div className="category-pills sub-pills">
              {accessoryCategories.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={filterCategory === entry.id ? "pill-btn active" : "pill-btn"}
                  onClick={() => setFilterCategory(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          )}

          {showAddForm && (
            <form className="item-form compact-add-form" onSubmit={(event) => void addItem(event)}>
              <div className="import-row">
                <select
                  className="compact-cat-select"
                  aria-label="单品品类"
                  value={category}
                  onChange={(event) => setCategory(event.target.value as OutfitCategoryId)}
                >
                  {OUTFIT_CATEGORIES.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={name}
                  placeholder="单品名称"
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <PhotoUpload
                compact
                label="单品图（可选）"
                photoId={itemPhotoId}
                onChange={setItemPhotoId}
              />
              <button type="submit" className="button secondary compact-btn">
                保存到衣橱
              </button>
            </form>
          )}

          {filteredItems.length === 0 ? (
            <p className="empty">当前筛选下暂无单品，点击「+ 新增单品」或切换品类。</p>
          ) : (
            <ul className="drawer-list">{filteredItems.map(renderDrawerItem)}</ul>
          )}
        </aside>

        <div className="panel-card outfit-stage">
          <div className="panel-card-head">
            <h3>全身比例画布</h3>
            <span className="hint">点击或拖入左侧单品 · 选中图层可调尺寸</span>
          </div>

          <ProportionMirrorCanvas
            photoId={backgroundPhotoId}
            onPhotoChange={changeBackground}
            photoLabel="全身照"
            emptyText="点击选择全身照片，或从左侧点击 / 拖入单品到画布"
            bodyMetrics={bodyMetrics}
            garmentMetrics={garmentMetrics}
            lockProportion={lockProportion}
            onLockProportionChange={setLockProportion}
            garmentOverlay={primaryOverlay}
            overlaySelected={Boolean(primaryUpperLayer && selectedLayerId === primaryUpperLayer.id)}
            onSelectOverlay={() => {
              if (primaryUpperLayer) {
                setSelectedLayerId(primaryUpperLayer.id);
              }
            }}
            onStageClick={() => setSelectedLayerId(undefined)}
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
              event.preventDefault();
            }}
            onDrop={handleDrop}
            extraLayers={secondaryLayers.map((layer) => (
              <LayerView
                key={layer.id}
                layer={layer}
                item={itemById.get(layer.itemId)}
                selected={selectedLayerId === layer.id}
                onSelect={() => setSelectedLayerId(layer.id)}
              />
            ))}
          />

          {selectedLayer && selectedLayerItem && (
            <div className="selected-layer-bar">
              <div className="selected-layer-head">
                <strong>
                  已选图层：{selectedLayerItem.name}（
                  {OUTFIT_CATEGORY_LABEL.get(selectedLayerItem.category) ??
                    selectedLayerItem.category}
                  ）
                </strong>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => removeLayer(selectedLayer.id)}
                >
                  移出画布
                </button>
              </div>
              {selectedIsUpper ? (
                <div className="compact-metrics-grid three-cols">
                  <label className="compact-field">
                    <span>衣长 (cm)</span>
                    <input
                      type="number"
                      min="20"
                      max="180"
                      step="0.5"
                      value={selectedLayerMeasurements?.lengthCm ?? 66}
                      onChange={(event) => {
                        const val = Number(event.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          updateLayerMeasurements(selectedLayer.id, { lengthCm: val });
                        }
                      }}
                    />
                  </label>
                  <label className="compact-field">
                    <span>肩宽 (cm)</span>
                    <input
                      type="number"
                      min="25"
                      max="80"
                      step="0.5"
                      value={selectedLayerMeasurements?.shoulderWidthCm ?? 45}
                      onChange={(event) => {
                        const val = Number(event.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          updateLayerMeasurements(selectedLayer.id, { shoulderWidthCm: val });
                        }
                      }}
                    />
                  </label>
                  <label className="compact-field">
                    <span>胸围 (cm)</span>
                    <input
                      type="number"
                      min="60"
                      max="180"
                      step="0.5"
                      value={selectedLayerMeasurements?.chestCm ?? 106}
                      onChange={(event) => {
                        const val = Number(event.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          updateLayerMeasurements(selectedLayer.id, { chestCm: val });
                        }
                      }}
                    />
                  </label>
                </div>
              ) : (
                <p className="hint compact-note">
                  画布坐标 ({Math.round(selectedLayer.x * 100)}%,{" "}
                  {Math.round(selectedLayer.y * 100)}%)
                  {selectedLayerMeasurements?.sizeLabel
                    ? ` · 尺码 ${selectedLayerMeasurements.sizeLabel}`
                    : ""}
                </p>
              )}
            </div>
          )}
        </div>

        <aside className="outfit-stack">
          <div className="panel-card">
            <div className="panel-card-head">
              <h3>本次组合清单</h3>
              <span className="badge">{layers.length} 件</span>
            </div>

            {layers.length === 0 ? (
              <p className="empty">
                画布暂无单品。从左侧衣橱点击「加入」或拖入单品，即可组合生成整套效果。
              </p>
            ) : (
              <ul className="stack-list">
                {layers.map((layer) => {
                  const item = itemById.get(layer.itemId);
                  if (!item) {
                    return null;
                  }
                  const slotLabel = OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category;
                  const active = selectedLayerId === layer.id;
                  const m = layer.measurements ?? item.measurements;
                  return (
                    <li key={layer.id} className={active ? "stack-card active" : "stack-card"}>
                      <button
                        type="button"
                        className="stack-card-main"
                        onClick={() => setSelectedLayerId(layer.id)}
                      >
                        <div className="drawer-thumb">
                          <ItemThumb item={item} size={16} />
                        </div>
                        <div className="drawer-info">
                          <span className="stack-title-row">
                            <span className="slot-badge">{slotLabel}</span>
                            <span className="drawer-name">{item.name}</span>
                          </span>
                          <span className="drawer-meta">
                            {m?.lengthCm ? `长 ${m.lengthCm}cm` : ""}
                            {m?.chestCm ? ` · 胸 ${m.chestCm}cm` : ""}
                            {!m?.lengthCm && !m?.chestCm
                              ? `位置 ${Math.round(layer.x * 100)}%,${Math.round(layer.y * 100)}%`
                              : ""}
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="stack-remove-btn"
                        aria-label={`移除 ${item.name}`}
                        onClick={() => removeLayer(layer.id)}
                      >
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="workbench-sticky-bar">
              <div className="sticky-meta-row">
                {estimateSummary && (
                  <span className={estimate?.cacheHit ? "estimate-pill cached" : "estimate-pill"}>
                    {estimateSummary}
                  </span>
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
                  <span>强制重生成</span>
                </label>
                {previewStatus?.configured && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => void checkEstimate()}
                    disabled={estimating || pending}
                  >
                    {estimating ? "估算中…" : "预估"}
                  </button>
                )}
              </div>

              <button
                type="button"
                className="button full-width"
                onClick={() => void generate()}
                disabled={pending}
              >
                {pending ? "组合生成中…" : "组合生成整套效果"}
              </button>

              <div className="save-row">
                <input
                  type="text"
                  value={lookName}
                  placeholder="组合方案名称（可选）"
                  onChange={(event) => setLookName(event.target.value)}
                />
                <button
                  type="button"
                  className="button secondary compact-btn"
                  onClick={() => void save()}
                  disabled={saving}
                >
                  {saving ? "保存中…" : "保存"}
                </button>
              </div>

              {status && <p className="error">{status}</p>}
              {notice && <p className="notice">{notice}</p>}
            </div>
          </div>

          {(generatedId || generatedAssetId) && (
            <div className="panel-card">
              <div className="panel-card-head">
                <h3>整套生成结果</h3>
                <span className="hint">{selectedItems.length} 件组合</span>
              </div>
              <PreviewImage photoId={generatedId} assetId={generatedAssetId} alt="整套搭配示意" />
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
