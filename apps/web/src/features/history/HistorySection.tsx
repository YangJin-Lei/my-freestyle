import { useEffect, useState } from "react";
import {
  callCapability,
  type FitFeedbackRecord,
  type HistoryView,
  messageOf,
  type PurchaseRecord,
} from "../../api";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: HistoryView };

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("zh-CN");
}

function purchaseMeta(purchase: PurchaseRecord): string {
  const parts = [purchase.category, purchase.sizeLabel, formatDate(purchase.purchasedAt)];
  if (purchase.price) {
    parts.push(`${purchase.price.amount} ${purchase.price.currency}`);
  }
  return parts.filter(Boolean).join(" · ");
}

function feedbackMeta(record: FitFeedbackRecord): string {
  return [record.brand, record.shop, formatDate(record.recordedAt)].filter(Boolean).join(" · ");
}

export function HistorySection() {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    callCapability<HistoryView>("history.list", {})
      .then((data) => {
        if (!cancelled) {
          setState({ status: "ready", data });
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setState({ status: "error", message: messageOf(cause) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="section">
      <h2>购买与反馈</h2>

      {state.status === "loading" && <p className="hint">正在读取…</p>}
      {state.status === "error" && <p className="error">{state.message}</p>}

      {state.status === "ready" && (
        <>
          <div className="domain">
            <div className="domain-head">
              <h3>购买记录</h3>
              <span className="hint">{state.data.purchases.length} 条</span>
            </div>
            {state.data.purchases.length === 0 ? (
              <p className="empty">还没有购买记录。录入功能会在下一阶段补上。</p>
            ) : (
              <ul className="record-list">
                {state.data.purchases.map((purchase) => (
                  <li key={purchase.id}>
                    <span className="primary">{purchase.offerId}</span>
                    <span className="meta">{purchaseMeta(purchase)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="domain">
            <div className="domain-head">
              <h3>穿着反馈</h3>
              <span className="hint">{state.data.feedback.length} 条</span>
            </div>
            {state.data.feedback.length === 0 ? (
              <p className="empty">还没有反馈。录入功能会在下一阶段补上。</p>
            ) : (
              <ul className="record-list">
                {state.data.feedback.map((record) => (
                  <li key={record.id}>
                    <span className="primary">
                      {record.feedback}
                      {record.comment ? ` · ${record.comment}` : ""}
                    </span>
                    <span className="meta">{feedbackMeta(record)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
