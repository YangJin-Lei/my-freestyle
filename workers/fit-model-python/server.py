#!/usr/bin/env python3
"""
Freestyle 可选 Python 数值合身推荐侧车（零第三方重依赖）。
支持两种运行模式：
1) HTTP 服务模式：python server.py --host 127.0.0.1 --port 8765
2) JSON-Lines stdio 模式：python server.py --stdio
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple

MODEL_ID = "python-fit-sidecar"
BASE_MODEL_VERSION = "py-fit-v1.0.0"

# 默认各维度权重与理想舒适余量（cm）
DIMENSION_CONFIG: Dict[str, Dict[str, Any]] = {
    "chestCm": {"weight": 0.42, "ideal_margin": 5.0, "tolerance": 6.0, "label": "胸围"},
    "shoulderWidthCm": {"weight": 0.26, "ideal_margin": 0.5, "tolerance": 3.5, "label": "肩宽"},
    "waistCm": {"weight": 0.18, "ideal_margin": 3.0, "tolerance": 5.0, "label": "腰围"},
    "hipCm": {"weight": 0.14, "ideal_margin": 4.0, "tolerance": 5.0, "label": "臀围"},
}

FIT_STYLE_MARGIN_DELTA: Dict[str, float] = {
    "slim": -2.0,
    "regular": 0.0,
    "oversized": 4.5,
}

FEEDBACK_BIAS: Dict[str, float] = {
    "偏小": -1.0,
    "偏紧": -1.0,
    "合适": 0.0,
    "偏大": 1.0,
    "偏松": 1.0,
}

# 可通过 /fit/train 校准的在线状态（可无缝替换为 scikit-learn / LightGBM 模型加载）
CALIBRATION_STATE: Dict[str, Any] = {
    "version": BASE_MODEL_VERSION,
    "bias_offset": 0.0,
    "sample_count": 0,
}


def _safe_float(value: Any) -> Optional[float]:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return float(value)
    return None


def _compute_history_shrinkage(history: Dict[str, Any], brand: Optional[str]) -> Tuple[float, int]:
    """经验贝叶斯偏差收缩：n / (n + 4) * mean_bias，防止小样本过拟合。"""
    feedbacks = history.get("feedback")
    if not isinstance(feedbacks, list):
        return 0.0, 0

    relevant: List[float] = []
    for entry in feedbacks:
        if not isinstance(entry, dict):
            continue
        if brand and entry.get("brand") and entry.get("brand") != brand:
            continue
        fb_val = str(entry.get("feedback", "")).strip()
        if fb_val in FEEDBACK_BIAS:
            relevant.append(FEEDBACK_BIAS[fb_val])

    n = len(relevant)
    if n == 0:
        return 0.0, 0
    mean_bias = sum(relevant) / n
    shrunk_bias = mean_bias * (n / (n + 4.0))
    return shrunk_bias, n


def _score_row(
    row_label: str,
    measurements: Dict[str, Any],
    body: Dict[str, Any],
    fit_style: Optional[str],
    shrunk_bias: float,
    history_n: int,
) -> Tuple[float, float, List[Dict[str, Any]]]:
    style_delta = FIT_STYLE_MARGIN_DELTA.get(fit_style or "regular", 0.0)
    # 若品牌历史反馈偏小（shrunk_bias < 0），则提高所需余量；偏大则略微收窄
    bias_margin_shift = -shrunk_bias * 2.0

    matched_weights = 0.0
    weighted_sum = 0.0
    contributions: List[Dict[str, Any]] = []

    for dim, cfg in DIMENSION_CONFIG.items():
        body_val = _safe_float(body.get(dim))
        garment_val = _safe_float(measurements.get(dim))
        if body_val is None or garment_val is None:
            continue

        weight = float(cfg["weight"])
        ideal_margin = float(cfg["ideal_margin"]) + (style_delta if dim == "chestCm" else 0.0) + bias_margin_shift
        tolerance = float(cfg["tolerance"])
        actual_margin = garment_val - body_val
        deviation = abs(actual_margin - ideal_margin)
        dim_score = math.exp(-((deviation / max(tolerance, 1.0)) ** 2))

        matched_weights += weight
        weighted_sum += weight * dim_score
        contributions.append(
            {
                "feature": dim,
                "weight": round(weight, 4),
                "contribution": round(weight * dim_score, 4),
                "detail": (
                    f"{cfg['label']}（{row_label}码）余量 {actual_margin:+.1f}cm，"
                    f"目标余量 {ideal_margin:+.1f}cm，得分 {dim_score:.2f}"
                ),
            }
        )

    if matched_weights <= 0.0:
        return 0.0, 0.0, []

    base_score = weighted_sum / matched_weights
    calibrated_score = max(0.0, min(1.0, base_score + float(CALIBRATION_STATE["bias_offset"])))

    # 根据匹配特征覆盖率与历史反馈量计算置信度
    coverage = min(1.0, matched_weights / sum(float(c["weight"]) for c in DIMENSION_CONFIG.values()))
    history_boost = 0.12 * (history_n / (history_n + 4.0)) if history_n > 0 else 0.0
    confidence = max(0.0, min(1.0, 0.25 + 0.63 * coverage + history_boost))

    if history_n > 0:
        contributions.append(
            {
                "feature": "history_shrinkage",
                "weight": round(history_boost, 4),
                "contribution": round(-abs(shrunk_bias) * 0.05, 4),
                "detail": f"参考 {history_n} 条同品牌反馈，收缩偏差 {shrunk_bias:+.2f}",
            }
        )

    return round(calibrated_score, 4), round(confidence, 4), contributions


def score_offer(payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    核心确定性打分入口。后续接入 scikit-learn / LightGBM 时，可保持本函数入参出参契约不变。
    """
    offer = payload.get("offer") if isinstance(payload.get("offer"), dict) else {}
    profile = payload.get("profile") if isinstance(payload.get("profile"), dict) else {}
    history = payload.get("history") if isinstance(payload.get("history"), dict) else {}
    body = profile.get("body") if isinstance(profile.get("body"), dict) else {}

    attributes = offer.get("attributes") if isinstance(offer.get("attributes"), dict) else {}
    fit_style = attributes.get("fit") if isinstance(attributes.get("fit"), str) else None
    brand = offer.get("brand") if isinstance(offer.get("brand"), str) else None

    size_chart = offer.get("sizeChart") if isinstance(offer.get("sizeChart"), dict) else {}
    rows = size_chart.get("rows") if isinstance(size_chart.get("rows"), list) else []

    shrunk_bias, history_n = _compute_history_shrinkage(history, brand)

    if not body or not rows:
        notes: List[str] = []
        if not body:
            notes.append("缺少个人身体档案（profile.body），无法计算多维尺码余量。")
        if not rows:
            notes.append("商品缺少可用尺码表（offer.sizeChart.rows）。")
        return {
            "score": 0.0,
            "confidence": 0.0,
            "featureContributions": [],
            "modelVersion": str(CALIBRATION_STATE["version"]),
            "notes": notes,
        }

    best: Optional[Tuple[float, float, str, List[Dict[str, Any]]]] = None
    for row in rows:
        if not isinstance(row, dict):
            continue
        label = str(row.get("label", "")).strip()
        measurements = row.get("measurements")
        if not label or not isinstance(measurements, dict):
            continue
        row_score, row_conf, row_contribs = _score_row(
            label, measurements, body, fit_style, shrunk_bias, history_n
        )
        if not row_contribs:
            continue
        if best is None or row_score > best[0]:
            best = (row_score, row_conf, label, row_contribs)

    if best is None:
        return {
            "score": 0.0,
            "confidence": 0.0,
            "featureContributions": [],
            "modelVersion": str(CALIBRATION_STATE["version"]),
            "notes": ["个人维度与商品尺码表无交集（至少需胸围/肩宽/腰围/臀围之一）。"],
        }

    best_score, best_conf, best_label, best_contribs = best
    return {
        "score": best_score,
        "recommendedSize": best_label,
        "confidence": best_conf,
        "featureContributions": best_contribs,
        "modelVersion": str(CALIBRATION_STATE["version"]),
        "notes": [f"最优匹配尺码 {best_label}（综合加权余量得分 {best_score:.2f}）"],
    }


def train_samples(payload: Dict[str, Any]) -> Dict[str, Any]:
    """轻量校准入口：依据历史样本数量更新模型版本标识。"""
    samples = payload.get("samples") if isinstance(payload.get("samples"), list) else []
    count = len(samples)
    CALIBRATION_STATE["sample_count"] = int(CALIBRATION_STATE["sample_count"]) + count
    CALIBRATION_STATE["version"] = f"{BASE_MODEL_VERSION}+n{CALIBRATION_STATE['sample_count']}"
    return {
        "id": MODEL_ID,
        "version": str(CALIBRATION_STATE["version"]),
    }


def health_payload() -> Dict[str, Any]:
    return {
        "ok": True,
        "status": "ready",
        "modelVersion": str(CALIBRATION_STATE["version"]),
        "algorithm": "weighted-margin-shrinkage",
    }


class SidecarHttpHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        # 避免将请求详情写入 stderr 泄露个人尺寸数据
        return

    def _send_json(self, status: int, body: Dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path.rstrip("/") == "/health":
            self._send_json(200, health_payload())
            return
        self._send_json(404, {"error": "not_found"})

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length > 2 * 1024 * 1024:
            self._send_json(413, {"error": "payload_too_large"})
            return
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("payload_must_be_object")
        except Exception:
            self._send_json(400, {"error": "invalid_json"})
            return

        path = self.path.rstrip("/")
        if path == "/fit/score":
            self._send_json(200, score_offer(payload))
            return
        if path == "/fit/train":
            self._send_json(200, train_samples(payload))
            return
        self._send_json(404, {"error": "not_found"})


def run_stdio_loop() -> None:
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        req_id: Optional[str] = None
        try:
            req = json.loads(text)
            if not isinstance(req, dict):
                raise ValueError("request_must_be_object")
            req_id = req.get("id")
            action = req.get("action")
            payload = req.get("payload") if isinstance(req.get("payload"), dict) else {}

            if action == "health":
                result = health_payload()
            elif action == "score":
                result = score_offer(payload)
            elif action == "train":
                result = train_samples(payload)
            else:
                raise ValueError(f"unsupported_action:{action}")

            sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": result}, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(
                json.dumps({"id": req_id, "ok": False, "error": str(exc)}, ensure_ascii=False) + "\n"
            )
            sys.stdout.flush()


def main() -> None:
    parser = argparse.ArgumentParser(description="Freestyle Python FitModel sidecar worker")
    parser.add_argument("--host", default="127.0.0.1", help="HTTP bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="HTTP port (default: 8765)")
    parser.add_argument("--stdio", action="store_true", help="Run in JSON-Lines stdio mode")
    args = parser.parse_args()

    if args.stdio:
        run_stdio_loop()
        return

    server = ThreadingHTTPServer((args.host, args.port), SidecarHttpHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
