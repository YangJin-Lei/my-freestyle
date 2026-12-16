"""Reference-based visual metrics and the stage-aware A/B decision."""

from collections import deque
import math

import numpy as np
from PIL import Image

from .embeddings import FaceEmbeddings
from .imaging import (
    align, block_similarity, blur, coordinates, decode_image, luma, ncc, pixels,
    register, sharpness, working_size,
)
from .validation import InputError, finite_number, optional_number

STAGES = ("apparel", "outfit", "pose")
WEIGHTS = {
    "apparel": {"background": 0.37, "face": 0.30, "frame": 0.11, "hem": 0.22},
    "outfit": {"background": 0.45, "face": 0.40, "frame": 0.15},
    "pose": {"background": 0.46, "face": 0.13, "frame": 0.16, "detail": 0.25},
}
NEUTRAL = 0.50


def _skin_histogram(rgb: np.ndarray) -> tuple[np.ndarray, float]:
    red, green, blue = np.moveaxis(rgb, -1, 0)
    gray = luma(rgb)
    cb, cr = 0.5 + 0.564 * (blue - gray), 0.5 + 0.713 * (red - gray)
    skin = (cb >= 0.26) & (cb <= 0.515) & (cr >= 0.515) & (cr <= 0.74) & (gray > 0.10)
    histogram, _, _ = np.histogram2d(
        cb[skin], cr[skin], bins=8, range=((0.25, 0.53), (0.50, 0.76)),
    )
    # Spread a little mass into neighboring bins so a small exposure change
    # does not turn an otherwise matching skin distribution into disjoint bins.
    padded = np.pad(histogram, 1)
    histogram = (
        4 * histogram + padded[:-2, 1:-1] + padded[2:, 1:-1]
        + padded[1:-1, :-2] + padded[1:-1, 2:]
    )
    return histogram / max(1.0, histogram.sum()), float(skin.mean())


def _face_similarity(ref: np.ndarray, cand: np.ndarray) -> float:
    if np.array_equal(ref, cand):
        return 1.0
    left, right = luma(ref), luma(cand)
    height, width = left.shape
    radius = max(0, min(10, round(min(width, height) * 0.14), (min(width, height) - 8) // 2))
    ref_band = left - blur(left, 2)
    cand_band = right - blur(right, 2)
    core = np.s_[radius:height - radius, radius:width - radius]

    def offset_score(dy: int, dx: int) -> float:
        patch = cand_band[radius + dy:height - radius + dy, radius + dx:width - radius + dx]
        return ncc(ref_band[core], patch) - 0.018 * math.hypot(dx, dy)

    best, dy, dx = max(
        (offset_score(dy, dx), dy, dx)
        for dy in range(-radius, radius + 1)
        for dx in range(-radius, radius + 1)
    )
    if best < 0.25 or best < offset_score(0, 0) + 0.05:
        dy, dx = 0, 0
    matched = np.s_[radius + dy:height - radius + dy, radius + dx:width - radius + dx]
    a, b = left[core], right[matched]
    if min(a.shape) < 3:
        return math.exp(-8 * float(np.mean(np.abs(ref - cand))))

    scale_scores = []
    for scale in (0.0, 0.8, 1.6):
        first, second = (blur(a, scale), blur(b, scale)) if scale else (a, b)
        low_texture = max(float(first.std()), float(second.std())) < 0.012
        if low_texture:
            scale_scores.append(math.exp(-7 * abs(float(first.mean() - second.mean()))))
            continue
        gradients_a = np.concatenate([np.diff(first, axis=axis).ravel() for axis in (0, 1)])
        gradients_b = np.concatenate([np.diff(second, axis=axis).ravel() for axis in (0, 1)])
        scale_scores.append(0.55 * max(0, ncc(first, second)) + 0.45 * max(0, ncc(gradients_a, gradients_b)))

    structure = float(np.dot(scale_scores, (0.55, 0.30, 0.15)))
    hist_a, skin_a = _skin_histogram(ref[core])
    hist_b, skin_b = _skin_histogram(cand[matched])
    if max(skin_a, skin_b) >= 0.06:
        skin = float(np.sqrt(hist_a * hist_b).sum()) * math.exp(-2 * abs(skin_a - skin_b))
    else:
        color_error = np.abs(ref[core].mean(axis=(0, 1)) - cand[matched].mean(axis=(0, 1)))
        skin = math.exp(-5 * float(color_error.mean()))
    baseline_detail = sharpness(a)
    detail = min(1.0, (sharpness(b) + 0.025) / (baseline_detail + 0.025))
    displacement = math.exp(-3.2 * math.hypot(dy, dx) / height)
    return (0.80 * structure + 0.20 * skin) * (0.67 + 0.33 * detail) * displacement


def _main_component(mask: np.ndarray) -> list[tuple[int, int]]:
    """Find the largest four-connected region in the torso change mask."""
    remaining = np.pad(mask, 1)
    coordinates_y, coordinates_x = np.where(remaining)
    largest = []
    for y, x in zip(coordinates_y.tolist(), coordinates_x.tolist()):
        if not remaining[y, x]:
            continue
        remaining[y, x] = False
        pending = deque([(y, x)])
        region = []
        while pending:
            row, col = pending.popleft()
            region.append((row - 1, col - 1))
            for near_y, near_x in ((row - 1, col), (row + 1, col), (row, col - 1), (row, col + 1)):
                if remaining[near_y, near_x]:
                    remaining[near_y, near_x] = False
                    pending.append((near_y, near_x))
        if len(region) > len(largest):
            largest = region
    return largest


def _hem_similarity(
    ref: np.ndarray, cand: np.ndarray, valid: np.ndarray, static: np.ndarray,
    top: float, target: float, foot: float | None, notes: list[str],
) -> float:
    height, width = valid.shape
    stop = min(0.99, foot + 0.025) if foot is not None else 0.99
    if not top < target < stop:
        notes.append("garment_hem_target_outside_visible_torso")
        return NEUTRAL
    error = np.mean(np.abs(ref - cand), axis=2)
    background_error = error[valid & static]
    if background_error.size and float(np.median(background_error)) > 0.18:
        notes.append("garment_hem_uncertain_due_to_background_change")
        return NEUTRAL
    noise = float(np.median(background_error)) if background_error.size else 0.0
    row_top, row_stop = round(top * height), round(stop * height)
    cols = slice(round(0.26 * width), round(0.74 * width))
    region = np.s_[row_top:row_stop, cols]
    changed = (error[region] > max(0.075, 2.4 * noise + 0.04)) & valid[region]
    padded = np.pad(changed.astype(np.uint8), 1)
    h, w = changed.shape
    support = sum(padded[dy:dy + h, dx:dx + w] for dy in range(3) for dx in range(3))
    component = _main_component(changed & (support >= 5))
    if len(component) < max(12, 0.025 * changed.size):
        notes.append("garment_hem_change_not_detected")
        return NEUTRAL
    rows, _ = np.asarray(component).T
    counts = np.bincount(rows)
    supported = np.flatnonzero(counts >= max(3, 0.15 * counts.max()))
    if (
        not supported.size or supported[0] > max(3, 0.14 * height)
        or supported[-1] >= h - max(2, round(0.01 * height))
        or supported[-1] - supported[0] < 0.035 * height
    ):
        notes.append("garment_hem_boundary_uncertain")
        return NEUTRAL
    observed = (row_top + supported[-1] + 1) / height
    error_y = max(0.0, abs(observed - target) - 1.0 / height)
    return math.exp(-((error_y / 0.095) ** 2))


def _background_mask(
    stage: str, shape: tuple[int, int], top: float, target: float | None, foot: float | None,
) -> np.ndarray:
    y, x = coordinates(shape)
    edges = (x < 0.18) | (x > 0.82)
    if stage == "apparel":
        bottom = max(0.65, target if target is not None else 0.65)
        lower = (y >= bottom) & (y <= (1.0 if foot is None else foot + 0.04))
        return edges | lower | (y < min(top, 0.04)) | (y >= 0.97)
    return edges | (y < 0.04) | ((y > 0.97) if stage == "outfit" else False)


def _score_candidate(
    stage: str, item: dict, original: Image.Image | None, reference: np.ndarray | None,
    embeddings: FaceEmbeddings | None, embedding_cache: dict[float, np.ndarray | None],
) -> dict:
    index = item.get("variantIndex")
    if not finite_number(index):
        raise InputError("variantIndex must be a finite number")
    for name in ("anchorTopY", "headTopY", "footBottomY"):
        value = optional_number(item, name)
        if value is not None and not 0 <= value <= 1:
            raise InputError(f"{name} must be normalized to [0, 1]")
    target = optional_number(item, "targetBottomY")
    top = item.get("anchorTopY", 0.20)
    foot = item.get("footBottomY")
    measured_head = item.get("headTopY")
    head, head_span = 0.04, 0.20
    if measured_head is not None and measured_head <= 0.90:
        head = measured_head
        head_span = min(0.20, max(0.055, top - head + 0.015)) if "anchorTopY" in item else 0.20
    image = decode_image(item.get("imageBase64"), "imageBase64")
    result = {"variantIndex": index}
    notes = []
    if reference is None:
        metrics = {"background": NEUTRAL, "face": NEUTRAL}
        notes.append("subject_reference_missing")
    else:
        height, width = reference.shape[:2]
        candidate = pixels(image, (width, height))
        static = _background_mask(stage, (height, width), top, target, foot)
        ref_gray, cand_gray = luma(reference), luma(candidate)
        dy, dx, confirmed = register(ref_gray, cand_gray, static)
        candidate, valid = align(candidate, dy, dx)
        if confirmed:
            drift = math.hypot(dx * original.width / width, dy * original.height / height)
            result["framingDriftPx"] = round(drift, 1)
        else:
            notes.append("framing_translation_uncertain")
        aspect_error = abs(math.log((image.width / image.height) / (original.width / original.height)))
        relative_drift = math.hypot(dx / width, dy / height)
        frame = math.exp(-8.0 * relative_drift - 5.0 * aspect_error)
        if aspect_error > 0.035:
            notes.append("aspect_ratio_changed")
        if relative_drift > 0.025:
            notes.append("framing_translation_detected")

        background = block_similarity(reference, candidate, static & valid, stage == "pose")
        face_box = np.s_[int(head * height):max(int(head * height) + 2, round((head + head_span) * height)),
                         round(0.33 * width):round(0.67 * width)]
        center_y = head + head_span / 2
        face = None
        if embeddings is not None:
            if center_y not in embedding_cache:
                embedding_cache[center_y] = embeddings.extract(original, center_y)
            a = embedding_cache[center_y]
            b = embeddings.extract(image, center_y + dy / height) if a is not None else None
            if a is not None and b is not None and a.shape == b.shape:
                face = float(np.clip((np.dot(a, b) - 0.20) / 0.75, 0, 1))
        if face is None:
            face = _face_similarity(reference[face_box], candidate[face_box])
        metrics = {"background": background, "face": face, "frame": frame}
        if background < 0.72:
            notes.append("background_or_static_region_changed")
        if face < 0.67:
            notes.append("face_region_changed")
        if stage == "pose":
            person = np.s_[round(0.05 * height):round(0.94 * height), round(0.25 * width):round(0.75 * width)]
            original_detail = sharpness(ref_gray[person])
            candidate_detail = sharpness(luma(candidate[person]))
            metrics["detail"] = min(1.0, (candidate_detail + 0.04) / (original_detail + 0.04))
            if metrics["detail"] < 0.70:
                notes.append("person_detail_reduced")
        if stage == "apparel" and target is not None:
            metrics["hem"] = _hem_similarity(reference, candidate, valid, static, top, target, foot, notes)
            result["garmentCoverageScore"] = round(100 * metrics["hem"], 1)

    weights = WEIGHTS[stage]
    overall = round(100 * sum(weights[k] * v for k, v in metrics.items()) / sum(weights[k] for k in metrics), 1)
    result.update(
        overall=overall,
        backgroundStability=round(100 * metrics["background"], 1),
        faceStability=round(100 * metrics["face"], 1),
        verdict="stable" if overall >= 80 else "acceptable" if overall >= 62 else "drift_warning",
        notes=notes,
    )
    return result


def score_candidates(payload: dict, embeddings: FaceEmbeddings | None = None) -> dict:
    stage = payload.get("stage")
    if stage not in STAGES:
        raise InputError("stage must be apparel, outfit, or pose")
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not all(isinstance(item, dict) for item in candidates):
        raise InputError("candidates must be an array of objects")
    if not candidates:
        return {"scores": []}
    original = decode_image(payload["subjectBase64"], "subjectBase64") if "subjectBase64" in payload else None
    reference = pixels(original, working_size(original.size)) if original is not None else None
    embedding_cache = {}
    scores = [_score_candidate(stage, item, original, reference, embeddings, embedding_cache) for item in candidates]
    if len({item["variantIndex"] for item in scores}) != len(scores):
        raise InputError("variantIndex values must be unique")
    response = {"scores": scores}
    if len(scores) == 2:
        winner, runner_up = sorted(scores, key=lambda item: item["overall"], reverse=True)
        if round(winner["overall"] - runner_up["overall"], 1) >= 3.0:
            winner["badge"] = "objectively_stabler"
            response["recommendedVariantIndex"] = winner["variantIndex"]
    return response
