import type { FitAdvice } from "../api";

export function FitAdviceView({ advice }: { advice: FitAdvice }) {
  return (
    <div className="advice">
      <div className="advice-head">
        <span className="advice-size">{advice.result.pick?.label ?? "—"}</span>
        <span className="advice-meta">
          适配分 {(advice.result.score * 100).toFixed(0)} · 置信度{" "}
          {(advice.result.confidence * 100).toFixed(0)}%
        </span>
      </div>
      <ul className="reasons">
        {advice.result.reasons.map((reason) => (
          <li key={`${reason.code}:${reason.message}`}>
            <span>{reason.message}</span>
            <code>{reason.code}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}
