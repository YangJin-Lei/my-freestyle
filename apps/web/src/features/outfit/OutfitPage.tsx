import { type DragEvent, type FormEvent, useEffect, useMemo, useState } from "react";
import { messageOf } from "../../api";
import { PhotoUpload } from "../../components/PhotoUpload";
import { PreviewImage } from "../../components/PreviewImage";
import { composeOutfitPreview } from "../../lib/composeImage";
import type { ItemRecord, OutfitItem, OutfitRecord } from "../../lib/db";
import {
  DEFAULT_FULL_BODY_KEY,
  deleteItem,
  getSetting,
  listItems,
  saveItem,
  saveOutfit,
  savePhoto,
} from "../../lib/photoStore";
import { usePhotoUrl } from "../../lib/useObjectUrl";

const CATEGORIES = [
  { id: "hair", label: "发型" },
  { id: "top", label: "上衣" },
  { id: "pants", label: "裤装" },
  { id: "outerwear", label: "外套" },
  { id: "shoes", label: "鞋" },
  { id: "bag", label: "包" },
  { id: "glasses", label: "眼镜" },
  { id: "necklace", label: "项链" },
] as const;

type CategoryId = (typeof CATEGORIES)[number]["id"];

const CATEGORY_LABEL = new Map<string, string>(
  CATEGORIES.map((category) => [category.id, category.label]),
);
const CATEGORY_ORDER = new Map<string, number>(
  CATEGORIES.map((category, index) => [category.id, index]),
);

interface Layer {
  id: string;
  itemId: string;
  x: number;
  y: number;
}

function LayerView(props: { layer: Layer; item?: ItemRecord; onRemove: () => void }) {
  const url = usePhotoUrl(props.item?.photoId);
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

export function OutfitPage() {
  const [backgroundPhotoId, setBackgroundPhotoId] = useState<string>();
  const [items, setItems] = useState<ItemRecord[]>([]);
  const [layers, setLayers] = useState<Layer[]>([]);
  const [category, setCategory] = useState<CategoryId>("top");
  const [name, setName] = useState("");
  const [itemPhotoId, setItemPhotoId] = useState<string>();
  const [lookName, setLookName] = useState("");
  const [generatedId, setGeneratedId] = useState<string>();
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);

  const backgroundUrl = usePhotoUrl(backgroundPhotoId);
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
    listItems()
      .then((records) => {
        if (!cancelled) {
          setItems(records);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setStatus(messageOf(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const invalidateGenerated = () => {
    setGeneratedId(undefined);
    setNotice("");
  };

  const addItem = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setStatus("请填写物品名称");
      return;
    }
    const record: ItemRecord = {
      id: crypto.randomUUID(),
      category,
      name: trimmed,
      photoId: itemPhotoId,
      createdAt: new Date().toISOString(),
    };
    try {
      await saveItem(record);
      setItems((previous) => [...previous, record]);
      setName("");
      setItemPhotoId(undefined);
      setStatus("");
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  const removeItem = async (itemId: string) => {
    try {
      await deleteItem(itemId);
      setItems((previous) => previous.filter((item) => item.id !== itemId));
      setLayers((previous) => previous.filter((layer) => layer.itemId !== itemId));
      invalidateGenerated();
    } catch (cause) {
      setStatus(messageOf(cause));
    }
  };

  const addLayer = (itemId: string, x = 0.5, y = 0.5) => {
    setLayers((previous) => [...previous, { id: crypto.randomUUID(), itemId, x, y }]);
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
      const blob = await composeOutfitPreview({
        title: "整套搭配示意",
        note: "示意图（占位）：真实 AI 合成待后端接入",
        backgroundPhotoId,
        layers: layers.map((layer) => {
          const item = itemById.get(layer.itemId);
          return {
            photoId: item?.photoId,
            label: item?.name ?? "物品",
            x: layer.x,
            y: layer.y,
          };
        }),
      });
      setGeneratedId(await savePhoto(blob, "generated"));
      setNotice("已生成占位示意；确认搭配后可保存配置。");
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
    if (!generatedId) {
      setStatus("请先生成整套示意");
      return;
    }
    if (layers.length === 0) {
      setStatus("请先添加至少一件物品");
      return;
    }

    const snapshot = new Map<string, OutfitItem>();
    for (const layer of layers) {
      const item = itemById.get(layer.itemId);
      if (item) {
        snapshot.set(item.id, {
          id: item.id,
          category: item.category,
          name: item.name,
          photoId: item.photoId,
        });
      }
    }

    const outfit: OutfitRecord = {
      id: crypto.randomUUID(),
      name: lookName.trim() || `搭配 ${new Date().toLocaleDateString("zh-CN")}`,
      backgroundPhotoId,
      layers: layers.map((layer) => ({ itemId: layer.itemId, x: layer.x, y: layer.y })),
      items: [...snapshot.values()],
      imageId: generatedId,
      createdAt: new Date().toISOString(),
    };

    setSaving(true);
    setStatus("");
    try {
      await saveOutfit(outfit);
      setNotice("配置已保存，可在「保存配置」查看。");
    } catch (cause) {
      setStatus(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  const sortedLayers = [...layers].sort((left, right) => {
    const leftCategory = itemById.get(left.itemId)?.category ?? "";
    const rightCategory = itemById.get(right.itemId)?.category ?? "";
    return (CATEGORY_ORDER.get(leftCategory) ?? 99) - (CATEGORY_ORDER.get(rightCategory) ?? 99);
  });

  return (
    <section className="section">
      <h2>综合搭配</h2>
      <p className="hint">
        以全身照片为画布，从左侧物品面板拖入衣服、鞋包、眼镜等物品；生成占位示意后可保存整套配置。
      </p>

      <div className="outfit-layout">
        <div className="outfit-palette">
          <h3>物品面板</h3>
          <form className="item-form" onSubmit={(event) => void addItem(event)}>
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value as CategoryId)}
            >
              {CATEGORIES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={name}
              placeholder="物品名称，如：黑色手提包"
              onChange={(event) => setName(event.target.value)}
            />
            <PhotoUpload
              compact
              label="物品照片（可选）"
              photoId={itemPhotoId}
              onChange={setItemPhotoId}
            />
            <button type="submit" className="button secondary">
              添加物品
            </button>
          </form>

          {items.length === 0 ? (
            <p className="empty">还没有物品，先在上方添加。</p>
          ) : (
            <ul className="palette-list">
              {items.map((item) => (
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
                    <span className="palette-name">{item.name}</span>
                    <span className="palette-meta">
                      {CATEGORY_LABEL.get(item.category) ?? item.category}
                    </span>
                  </span>
                  <span className="palette-actions">
                    <button type="button" className="link-button" onClick={() => addLayer(item.id)}>
                      添加
                    </button>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void removeItem(item.id)}
                    >
                      删除
                    </button>
                  </span>
                </li>
              ))}
            </ul>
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
          <div
            className="outfit-canvas"
            role="application"
            aria-label="搭配画布，可拖入物品"
            onDragOver={(event) => {
              if (backgroundPhotoId) {
                event.preventDefault();
              }
            }}
            onDrop={handleDrop}
          >
            {backgroundUrl ? (
              <img className="canvas-background" src={backgroundUrl} alt="全身照片" />
            ) : (
              <span className="canvas-empty">
                {backgroundPhotoId ? "加载中…" : "请先选择全身照片"}
              </span>
            )}
            {backgroundUrl && layers.length === 0 && (
              <span className="canvas-tip">拖动物品到这里，或点击「添加」</span>
            )}
            {sortedLayers.map((layer) => (
              <LayerView
                key={layer.id}
                layer={layer}
                item={itemById.get(layer.itemId)}
                onRemove={() => removeLayer(layer.id)}
              />
            ))}
          </div>

          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => void generate()}
              disabled={pending}
            >
              {pending ? "生成中…" : "生成整套示意"}
            </button>
          </div>

          {status && <p className="error">{status}</p>}
          {notice && <p className="notice">{notice}</p>}

          <PreviewImage
            photoId={generatedId}
            alt="整套搭配占位示意"
            caption="示意图（占位）：全身照片与所选物品本地合成"
          />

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
