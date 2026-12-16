"""Recency-weighted preference inference from selected variants."""

from collections import Counter, defaultdict
from dataclasses import dataclass
import math
from statistics import median

from .validation import InputError, optional_number, optional_text

HALF_LIFE_DAYS = 60
PRIOR_WEIGHT = 4.0
COMPLEXITIES = {"low", "medium", "high"}
FIT_EASE = {"slim": -4.0, "regular": 0.0, "relaxed": 5.0, "loose": 5.0, "oversized": 6.0}
FIT_ZH = {"slim": "修身", "regular": "常规", "relaxed": "宽松", "loose": "宽松", "oversized": "廓形宽松"}
COMPLEXITY_ZH = {"low": "低", "medium": "中", "high": "高"}


@dataclass(frozen=True)
class Selection:
    stage: str
    reasons: frozenset[str]
    category: str | None
    fit: str | None
    size: str | None
    chest: float | None
    length: float | None
    complexity: str | None
    timestamp: float | None

    @classmethod
    def from_json(cls, record: dict) -> "Selection":
        reasons = record.get("reasons")
        if not isinstance(reasons, list) or not all(isinstance(reason, str) for reason in reasons):
            raise InputError("each record must contain a reasons array of strings")
        stage = optional_text(record, "stage")
        if stage is None:
            raise InputError("each record must contain a nonempty stage")
        labels = {key: optional_text(record, key) for key in ("category", "fit", "selectedSize", "complexity")}
        chest = optional_number(record, "garmentChestCm")
        length = optional_number(record, "garmentLengthCm")
        timestamp = optional_number(record, "createdAt")
        if timestamp is not None and abs(timestamp) >= 100_000_000_000:
            timestamp /= 1000
        return cls(
            stage.casefold(), frozenset(reason.strip() for reason in reasons if reason.strip()),
            labels["category"].casefold() if labels["category"] else None,
            labels["fit"].casefold() if labels["fit"] else None,
            labels["selectedSize"].casefold() if labels["selectedSize"] else None,
            chest if chest is not None and chest > 0 else None,
            length if length is not None and length > 0 else None,
            labels["complexity"].casefold() if labels["complexity"] else None,
            timestamp,
        )


def _top_label(votes: dict[str, float]) -> str | None:
    return min(votes, key=lambda label: (-votes[label], label)) if votes else None


def _bias(observations: list[tuple[float, float]], low: float, high: float) -> float:
    evidence = math.fsum(max(low, min(high, value)) * weight for value, weight in observations)
    weight = math.fsum(weight for _, weight in observations)
    return round(max(low, min(high, evidence / (weight + PRIOR_WEIGHT))), 2) or 0.0


def _measurement_baselines(records: list[Selection], field: str) -> dict:
    measurements = defaultdict(list)
    for record in records:
        value = getattr(record, field)
        if record.stage in {"apparel", "outfit"} and value is not None:
            measurements[record.category, record.size].append(value)
    return {key: median(values) for key, values in measurements.items() if len(values) >= 3}


def _ease_signal(record: Selection, baseline: float | None) -> float | None:
    fit_signal = FIT_EASE.get(record.fit)
    if "prefer_looser" in record.reasons and "prefer_slimmer" not in record.reasons:
        fit_signal = 5.0
    if "prefer_slimmer" in record.reasons and "prefer_looser" not in record.reasons:
        fit_signal = -4.0
    if baseline is None or record.chest is None:
        return fit_signal
    delta = max(-6.0, min(8.0, record.chest - baseline))
    return delta if fit_signal is None else 0.75 * fit_signal + 0.25 * delta


def _prompt(fit: str | None, complexity: str | None, primary_reason: str | None) -> str:
    fit_directions = {
        "relaxed": "favor a relaxed drape around the chest and waist",
        "loose": "favor a relaxed drape around the chest and waist",
        "oversized": "favor an oversized drape around the chest and waist",
        "regular": "favor a regular drape around the chest and waist",
        "slim": "favor a closer drape around the chest and waist",
    }
    reason_directions = {
        "better_fit": "prioritize realistic garment fit",
        "accurate_length": "prioritize accurate garment length",
        "better_face": "preserve facial identity and detail",
        "better_texture": "preserve the fabric texture",
        "natural_pose": "favor a natural pose",
        "better_lighting": "preserve consistent lighting",
    }
    guidance = []
    if fit in fit_directions:
        guidance.append(fit_directions[fit])
    if primary_reason in reason_directions:
        guidance.append(reason_directions[primary_reason])
    if complexity:
        guidance.append(f"favor {complexity} rendering complexity")
    if not guidance:
        guidance.append("favor a natural, consistent try-on")
    return "Subtle user preference: " + ", ".join(guidance) + " while honoring calibrated hem and shoulder boundaries."


def summarize_preferences(payload: dict) -> dict:
    category = optional_text(payload, "category")
    category = category.casefold() if category else None
    raw_records = payload.get("records")
    if not isinstance(raw_records, list) or not all(isinstance(record, dict) for record in raw_records):
        raise InputError("records must be an array of objects")
    records = [Selection.from_json(record) for record in raw_records]
    latest = max((record.timestamp for record in records if record.timestamp is not None), default=None)
    chest_baselines = _measurement_baselines(records, "chest")
    length_baselines = _measurement_baselines(records, "length")
    reason_weights = defaultdict(float)
    reason_counts = Counter()
    fits = defaultdict(float)
    complexities = defaultdict(float)
    chest = []
    length = []
    for record in records:
        weight = 1.0
        if latest is not None:
            weight = 0.5 if record.timestamp is None else math.exp(
                -math.log(2) * (latest - record.timestamp) / (HALF_LIFE_DAYS * 86400)
            )
        if category is not None and category == record.category:
            weight *= 1.5
        reason_counts.update(record.reasons)
        for reason in record.reasons:
            reason_weights[reason] += weight
        if record.complexity in COMPLEXITIES:
            complexities[record.complexity] += weight * (1.15 if "better_texture" in record.reasons else 1.0)
        if record.stage not in {"apparel", "outfit"}:
            continue
        fit_weight = weight * (1.25 if "better_fit" in record.reasons else 1.0)
        if record.fit:
            fits[record.fit] += fit_weight
        key = record.category, record.size
        signal = _ease_signal(record, chest_baselines.get(key))
        if signal is not None:
            chest.append((signal, fit_weight))
        if record.length is not None and key in length_baselines:
            length_weight = weight * (1.35 if "accurate_length" in record.reasons else 1.0)
            length.append((record.length - length_baselines[key], length_weight))

    fit, complexity = _top_label(fits), _top_label(complexities)
    reason_order = sorted(reason_counts, key=lambda code: (-reason_weights[code], -reason_counts[code], code))
    chest_bias, length_bias = _bias(chest, -6.0, 8.0), _bias(length, -5.0, 5.0)
    count = len(records)
    zh = [f"已记录 {count} 次 A/B 选择"]
    en = [f"{count} A/B {'selection' if count == 1 else 'selections'} recorded"]
    if fit:
        zh.append(f"偏好{FIT_ZH.get(fit, fit)}版型")
        en.append(f"preferred fit: {fit}")
    if complexity:
        zh.append(f"偏好{COMPLEXITY_ZH[complexity]}渲染复杂度")
        en.append(f"preferred rendering complexity: {complexity}")
    if chest_bias:
        zh.append(f"胸围余量倾向 {chest_bias:+g} cm")
        en.append(f"chest ease bias {chest_bias:+g} cm")
    if length_bias:
        zh.append(f"衣长倾向 {length_bias:+g} cm")
        en.append(f"length bias {length_bias:+g} cm")
    result = {
        "totalSelections": count,
        "source": "python_evaluator",
        "chestEaseBiasCm": chest_bias,
        "lengthBiasCm": length_bias,
        "topReasons": [{"code": code, "count": reason_counts[code]} for code in reason_order],
        "summaryZh": "，".join(zh) + "。",
        "summaryEn": ", ".join(en) + ".",
    }
    if fit:
        result["preferredFit"] = fit
    if complexity:
        result["preferredComplexity"] = complexity
    if count >= 3:
        result["promptHint"] = _prompt(fit, complexity, reason_order[0] if reason_order else None)
    return result
