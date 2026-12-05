import { useEffect, useState } from "react";
import { PreviewImage } from "../../components/PreviewImage";
import type { OutfitRecord } from "../../lib/db";
import { OUTFIT_CATEGORY_LABEL } from "../../lib/outfitCategories";
import { deleteOutfit, listOutfits } from "../../lib/photoStore";
import { usePhotoUrl } from "../../lib/useObjectUrl";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; outfits: OutfitRecord[] };

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
}

function OutfitThumb({ photoId }: { photoId: string }) {
  const url = usePhotoUrl(photoId);
  return <div className="saved-thumb">{url ? <img src={url} alt="配置缩略图" /> : null}</div>;
}

export function SavedPage() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [selectedId, setSelectedId] = useState<string>();
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    listOutfits()
      .then((outfits) => {
        if (!cancelled) {
          setState({ status: "ready", outfits });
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

  const remove = async (id: string) => {
    if (!window.confirm("确定删除这个配置吗？")) {
      return;
    }
    try {
      await deleteOutfit(id);
      setState((previous) =>
        previous.status === "ready"
          ? { status: "ready", outfits: previous.outfits.filter((outfit) => outfit.id !== id) }
          : previous,
      );
      if (selectedId === id) {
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
      <p className="hint">综合搭配生成并保存的整套配置会出现在这里。</p>

      {state.status === "loading" && <p className="hint">正在读取…</p>}
      {state.status === "error" && <p className="error">{state.message}</p>}
      {notice && <p className="notice">{notice}</p>}

      {selected && (
        <div className="saved-detail">
          <PreviewImage
            photoId={selected.imageId}
            alt={selected.name}
            caption={`生成于 ${formatDate(selected.createdAt)}`}
          />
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
              <OutfitThumb photoId={outfit.imageId} />
              <span className="saved-text">
                <span className="saved-name">{outfit.name}</span>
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
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void remove(outfit.id)}
                >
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
