import { useEffect, useState } from "react";
import {
  assetUrl,
  deleteWardrobeOutfit,
  listWardrobeItems,
  listWardrobeOutfits,
  messageOf,
  upsertWardrobeItem,
  upsertWardrobeOutfit,
  type WardrobeItem,
  type WardrobeOutfit,
} from "../../api";
import { PreviewImage } from "../../components/PreviewImage";
import type { OutfitRecord } from "../../lib/db";
import { OUTFIT_CATEGORY_LABEL } from "../../lib/outfitCategories";
import {
  deleteOutfit as deleteLegacyOutfit,
  listOutfits as listLegacyOutfits,
} from "../../lib/photoStore";
import { uploadPhotoAsset } from "../../lib/preview";
import { usePhotoUrl } from "../../lib/useObjectUrl";

interface UnifiedSavedOutfit {
  readonly id: string;
  readonly source: "backend" | "legacy";
  readonly name: string;
  readonly createdAt: string;
  readonly previewAssetId?: string;
  readonly legacyImageId?: string;
  readonly notes?: string;
  readonly items: readonly {
    readonly id: string;
    readonly name: string;
    readonly category: string;
  }[];
}

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; outfits: UnifiedSavedOutfit[] };

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
}

function OutfitThumb(props: { photoId?: string; assetId?: string }) {
  const localUrl = usePhotoUrl(props.photoId);
  const url = localUrl ?? (props.assetId ? assetUrl(props.assetId) : undefined);
  return <div className="saved-thumb">{url ? <img src={url} alt="配置缩略图" /> : null}</div>;
}

function toUnifiedOutfit(
  outfit: WardrobeOutfit,
  itemMap: ReadonlyMap<string, WardrobeItem>,
): UnifiedSavedOutfit {
  const ids =
    outfit.itemIds.length > 0 ? outfit.itemIds : outfit.layers.map((layer) => layer.itemId);
  const resolvedItems = ids.map((id) => {
    const found = itemMap.get(id);
    return {
      id,
      name: found?.title ?? id,
      category: found?.category ?? "other",
    };
  });
  return {
    id: outfit.id,
    source: "backend",
    name: outfit.name,
    createdAt: outfit.createdAt,
    previewAssetId: outfit.previewAssetId ?? outfit.compositeAssetId,
    notes: outfit.notes,
    items: resolvedItems,
  };
}

function toLegacyUnifiedOutfit(outfit: OutfitRecord): UnifiedSavedOutfit {
  return {
    id: outfit.id,
    source: "legacy",
    name: outfit.name,
    createdAt: outfit.createdAt,
    legacyImageId: outfit.imageId,
    items: outfit.items.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
    })),
  };
}

async function loadAllOutfits(): Promise<{
  outfits: UnifiedSavedOutfit[];
  legacyPending: OutfitRecord[];
}> {
  const [remoteOutfitsRes, remoteItemsRes, localOutfits] = await Promise.all([
    listWardrobeOutfits().catch(() => undefined),
    listWardrobeItems().catch(() => undefined),
    listLegacyOutfits().catch(() => [] as OutfitRecord[]),
  ]);

  if (remoteOutfitsRes) {
    const itemMap = new Map((remoteItemsRes?.items ?? []).map((item) => [item.id, item]));
    const backendList = remoteOutfitsRes.outfits.map((entry) => toUnifiedOutfit(entry, itemMap));
    const backendIds = new Set(backendList.map((entry) => entry.id));
    const unmigrated = localOutfits.filter((entry) => !backendIds.has(entry.id));
    return {
      outfits: [...backendList, ...unmigrated.map(toLegacyUnifiedOutfit)],
      legacyPending: unmigrated,
    };
  }

  return {
    outfits: localOutfits.map(toLegacyUnifiedOutfit),
    legacyPending: [],
  };
}

export function SavedPage() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [legacyOutfits, setLegacyOutfits] = useState<OutfitRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [migrating, setMigrating] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    loadAllOutfits()
      .then(({ outfits, legacyPending }) => {
        if (!cancelled) {
          setState({ status: "ready", outfits });
          setLegacyOutfits(legacyPending);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: cause instanceof Error ? cause.message : "读取保存配置失败",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const migrateLegacyOutfits = async () => {
    if (legacyOutfits.length === 0) {
      return;
    }
    setMigrating(true);
    setNotice("");
    try {
      for (const legacy of legacyOutfits) {
        const personAssetId = await uploadPhotoAsset(legacy.backgroundPhotoId);
        const previewAssetId = await uploadPhotoAsset(legacy.imageId);
        for (const item of legacy.items) {
          const itemAssetId = item.photoId ? await uploadPhotoAsset(item.photoId) : undefined;
          await upsertWardrobeItem({
            id: item.id,
            category: item.category,
            title: item.name,
            assetId: itemAssetId,
            measurements: {},
            tags: [],
          });
        }
        await upsertWardrobeOutfit({
          id: legacy.id,
          name: legacy.name,
          scene: "outfit",
          personAssetId,
          previewAssetId,
          layers: legacy.layers.map((layer, index) => ({
            itemId: layer.itemId,
            x: layer.x,
            y: layer.y,
            zIndex: index,
          })),
          itemIds: legacy.items.map((item) => item.id),
        });
        await deleteLegacyOutfit(legacy.id).catch(() => undefined);
      }
      const refreshed = await loadAllOutfits();
      setState({ status: "ready", outfits: refreshed.outfits });
      setLegacyOutfits(refreshed.legacyPending);
      setNotice(`已将 ${legacyOutfits.length} 套历史方案导入后端衣橱。`);
    } catch (cause) {
      setNotice(messageOf(cause));
    } finally {
      setMigrating(false);
    }
  };

  const remove = async (entry: UnifiedSavedOutfit) => {
    if (!window.confirm("确定删除这个配置吗？")) {
      return;
    }
    try {
      if (entry.source === "backend") {
        await deleteWardrobeOutfit(entry.id);
      } else {
        await deleteLegacyOutfit(entry.id);
        setLegacyOutfits((previous) => previous.filter((item) => item.id !== entry.id));
      }
      setState((previous) =>
        previous.status === "ready"
          ? {
              status: "ready",
              outfits: previous.outfits.filter((outfit) => outfit.id !== entry.id),
            }
          : previous,
      );
      if (selectedId === entry.id) {
        setSelectedId(undefined);
      }
      setNotice("配置已删除");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "删除失败");
    }
  };

  const selected =
    state.status === "ready" ? state.outfits.find((outfit) => outfit.id === selectedId) : undefined;

  return (
    <section className="section">
      <h2>保存配置</h2>

      {legacyOutfits.length > 0 && (
        <div className="migration-banner">
          <span>检测到 {legacyOutfits.length} 套旧版浏览器本地保存方案</span>
          <button
            type="button"
            className="button secondary"
            onClick={() => void migrateLegacyOutfits()}
            disabled={migrating}
          >
            {migrating ? "导入中…" : "导入到后端衣橱"}
          </button>
        </div>
      )}

      {state.status === "loading" && <p className="status-text">正在读取…</p>}
      {state.status === "error" && <p className="error">{state.message}</p>}
      {notice && <p className="notice">{notice}</p>}

      {selected && (
        <div className="saved-detail">
          <PreviewImage
            photoId={selected.legacyImageId}
            assetId={selected.previewAssetId}
            alt={selected.name}
          />
          {selected.notes && <p className="hint">{selected.notes}</p>}
          <ul className="record-list">
            {selected.items.map((item) => (
              <li key={item.id}>
                <span className="primary">{item.name}</span>
                <span className="meta">
                  {OUTFIT_CATEGORY_LABEL.get(item.category) ?? item.category}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {state.status === "ready" && state.outfits.length === 0 && (
        <p className="empty">
          还没有保存的配置。前往{" "}
          <a className="text-link" href="#/outfit">
            综合搭配
          </a>{" "}
          生成并保存。
        </p>
      )}

      {state.status === "ready" && state.outfits.length > 0 && (
        <ul className="saved-list">
          {state.outfits.map((outfit) => (
            <li className="saved-item" key={outfit.id}>
              <OutfitThumb photoId={outfit.legacyImageId} assetId={outfit.previewAssetId} />
              <span className="saved-text">
                <span className="saved-name">
                  {outfit.name}
                  {outfit.source === "legacy" ? <span className="badge">本地旧版</span> : null}
                </span>
                <span className="saved-meta">
                  {formatDate(outfit.createdAt)} · {outfit.items.length} 件物品
                </span>
              </span>
              <span className="saved-actions">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setSelectedId(outfit.id)}
                >
                  查看
                </button>
                <button type="button" className="link-button" onClick={() => void remove(outfit)}>
                  删除
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
