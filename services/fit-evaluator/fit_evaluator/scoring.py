"""Reference-based visual metrics and the stage-aware A/B decision."""

from dataclasses import dataclass, field
import math

import numpy as np
from PIL import Image

from .embeddings import FaceEmbeddings
from .face_compare import FaceView, compare_views, prepare_face
from .garment import ColorPalette, UpperGarmentParser, garment_palette, observe_hem
from .imaging import (
    align, block_similarity, candidate_items, coordinates, decode_image, luma,
    pixels, register, rgb_to_lab, sharpness, working_size,
)
from .validation import InputError, optional_anchor, optional_base64, optional_number

STAGES = ("apparel", "outfit", "pose")
WEIGHTS = {
    "apparel": {"background": 0.37, "face": 0.30, "frame": 0.11, "hem": 0.22},
    "outfit": {"background": 0.45, "face": 0.40, "frame": 0.15},
    "pose": {"background": 0.46, "face": 0.13, "frame": 0.16, "detail": 0.25},
}
NEUTRAL = 0.50


@dataclass(frozen=True)
class SheetCandidate:
    image: Image.Image
    face_crop: Image.Image
    face_verdict: str
    target: float | None


@dataclass
class BatchEvaluation:
    response: dict
    subject_image: Image.Image | None = None
    garment_image: Image.Image | None = None
    subject_crop: Image.Image | None = None
    panels: list[SheetCandidate] = field(default_factory=list)


@dataclass
class Reference:
    image: Image.Image
    rgb: np.ndarray
    gray: np.ndarray
    lab: np.ndarray | None
    faces: dict[tuple[float | None, float | None], FaceView] = field(default_factory=dict)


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


def panel_image(image: Image.Image) -> Image.Image:
    image = image.copy()
    image.thumbnail((840, 840), Image.Resampling.LANCZOS)
    return image


def _score_candidate(
    stage: str, item: dict, reference: Reference | None, embeddings: FaceEmbeddings | None,
    parser: UpperGarmentParser | None, sheet: BatchEvaluation | None,
    subject_head: float | None, subject_shoulder: float | None, shared_palette: ColorPalette | None,
) -> dict:
    shoulder = optional_anchor(item, "anchorTopY")
    foot = optional_anchor(item, "footBottomY")
    head = optional_anchor(item, "headTopY")
    target = optional_number(item, "targetBottomY")
    subject_top = subject_shoulder if subject_shoulder is not None else shoulder
    top = subject_top if subject_top is not None else 0.20
    image = decode_image(item.get("imageBase64"), "imageBase64")
    garment_base64 = optional_base64(item, "garmentBase64", "candidates[].garmentBase64")
    palette = shared_palette
    if garment_base64 is not None:
        garment = decode_image(garment_base64, "candidates[].garmentBase64")
        palette = garment_palette(garment) if stage == "apparel" and reference is not None else None
    result = {"variantIndex": item["variantIndex"]}
    notes = []
    if stage == "apparel":
        result["observedBottomY"] = None
    if reference is None:
        metrics = {"background": NEUTRAL, "face": NEUTRAL}
        notes.append("subject_reference_missing")
    else:
        height, width = reference.gray.shape
        candidate = pixels(image, (width, height))
        static = _background_mask(stage, (height, width), top, target, foot)
        dy, dx, confirmed = register(reference.gray, luma(candidate), static)
        candidate, valid = align(candidate, dy, dx)
        shift = (dx / width, dy / height)
        if confirmed:
            drift = math.hypot(shift[0] * reference.image.width, shift[1] * reference.image.height)
            result["framingDriftPx"] = round(drift, 1)
        else:
            notes.append("framing_translation_uncertain")
        aspect_error = abs(math.log((image.width / image.height) / (reference.image.width / reference.image.height)))
        relative_drift = math.hypot(*shift)
        frame = math.exp(-8.0 * relative_drift - 5.0 * aspect_error)
        if aspect_error > 0.035:
            notes.append("aspect_ratio_changed")
        if relative_drift > 0.025:
            notes.append("framing_translation_detected")

        ref_head = subject_head if subject_head is not None else head
        cache_key = (ref_head, subject_top)
        if cache_key not in reference.faces:
            reference.faces[cache_key] = prepare_face(reference.image, embeddings, ref_head, subject_top)
        original_face = reference.faces[cache_key]
        candidate_head = head if head is not None else ref_head
        candidate_top = shoulder if shoulder is not None else subject_top
        if candidate_head is not None:
            candidate_head = max(0.0, min(.95, candidate_head + shift[1]))
        if candidate_top is not None:
            candidate_top = max(0.0, min(1.0, candidate_top + shift[1]))
        candidate_face = prepare_face(image, embeddings, candidate_head, candidate_top, .5 + shift[0])
        compared_face = compare_views(original_face, candidate_face, shift, allow_reframe=stage == "pose")
        face = compared_face["faceScore"] / 100
        result["faceEngine"] = compared_face["faceEngine"]
        if "cosineSimilarity" in compared_face:
            result["faceCosineSimilarity"] = compared_face["cosineSimilarity"]
        if sheet is not None:
            if sheet.subject_crop is None:
                sheet.subject_crop = original_face.crop
            sheet.panels.append(SheetCandidate(
                panel_image(image), candidate_face.crop, compared_face["verdict"], target,
            ))

        background = block_similarity(reference.rgb, candidate, static & valid, stage == "pose")
        metrics = {"background": background, "face": face, "frame": frame}
        if background < .72:
            notes.append("background_or_static_region_changed")
        if face < .67:
            notes.append("face_region_changed")
        if stage == "pose":
            person = np.s_[round(.05 * height):round(.94 * height), round(.25 * width):round(.75 * width)]
            original_detail = sharpness(reference.gray[person])
            candidate_detail = sharpness(luma(candidate[person]))
            metrics["detail"] = min(1.0, (candidate_detail + .04) / (original_detail + .04))
            if metrics["detail"] < .70:
                notes.append("person_detail_reduced")
        if stage == "apparel":
            observed = observe_hem(
                reference.lab, candidate, valid, top, foot, notes, parser=parser, palette=palette,
            )
            if observed is not None:
                observed += shift[1]
                if 0 <= observed <= 1:
                    result["observedBottomY"] = round(observed, 5)
                else:
                    notes.append("garment_hem_observation_outside_frame")
                    observed = None
            if target is not None:
                stop = min(.99, foot + .025) if foot is not None else .99
                if not top < target < stop:
                    notes.append("garment_hem_target_outside_visible_torso")
                    metrics["hem"] = NEUTRAL
                elif observed is None:
                    metrics["hem"] = NEUTRAL
                else:
                    error_y = max(0.0, abs(observed - target) - 1.0 / height)
                    metrics["hem"] = math.exp(-((error_y / .095) ** 2))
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


def _hem_delta(items: list[dict], scores: list[dict]) -> dict | None:
    a, b = sorted(zip(items, scores), key=lambda pair: pair[0]["variantIndex"])
    target_a, target_b = (optional_number(pair[0], "targetBottomY") for pair in (a, b))
    if target_a is None or target_b is None:
        return None
    target = target_b - target_a
    if not math.isfinite(target) or abs(target) + 1e-12 < .02:
        return None
    comparison = {
        "targetDeltaNorm": round(target, 5), "observedDeltaNorm": None,
        "directionMatched": None, "accuracyScore": None,
    }
    observed_a, observed_b = (pair[1].get("observedBottomY") for pair in (a, b))
    if observed_a is not None and observed_b is not None:
        observed = observed_b - observed_a
        direction_matches = observed * target > 0
        error = abs(observed - target)
        tolerance = max(.02, .45 * abs(target))
        comparison.update(
            observedDeltaNorm=round(observed, 5), directionMatched=direction_matches,
            accuracyScore=round(100 * math.exp(-((error / tolerance) ** 2)), 1),
        )
    return comparison


def evaluate_batch(
    payload: dict, embeddings: FaceEmbeddings | None = None, *,
    upper_body_parser: UpperGarmentParser | None = None, include_sheet: bool = False,
) -> BatchEvaluation:
    stage = payload.get("stage")
    if stage not in STAGES:
        raise InputError("stage must be apparel, outfit, or pose")
    items = candidate_items(payload)
    scores = []
    evaluation = BatchEvaluation({"scores": scores})
    garment_base64 = optional_base64(payload, "garmentBase64")
    garment = decode_image(garment_base64, "garmentBase64") if garment_base64 is not None else None
    if not items:
        return evaluation
    reference = None
    if "subjectBase64" in payload or include_sheet:
        original = decode_image(payload.get("subjectBase64"), "subjectBase64")
        rgb = pixels(original, working_size(original.size))
        reference = Reference(original, rgb, luma(rgb), rgb_to_lab(rgb) if stage == "apparel" else None)
        if include_sheet:
            evaluation.subject_image = panel_image(original)
            evaluation.garment_image = panel_image(garment) if garment is not None else None
    shared_palette = garment_palette(garment) if garment is not None and stage == "apparel" and reference is not None else None
    head = optional_anchor(payload, "headTopY")
    shoulder = optional_anchor(payload, "anchorTopY")
    for item in items:
        scores.append(_score_candidate(
            stage, item, reference, embeddings, upper_body_parser, evaluation if include_sheet else None, head, shoulder,
            shared_palette,
        ))
    if len(scores) == 2:
        winner, runner_up = sorted(scores, key=lambda item: item["overall"], reverse=True)
        if round(winner["overall"] - runner_up["overall"], 1) >= 3.0:
            winner["badge"] = "objectively_stabler"
            evaluation.response["recommendedVariantIndex"] = winner["variantIndex"]
        if stage == "apparel":
            comparison = _hem_delta(items, scores)
            if comparison is not None:
                evaluation.response["hemDeltaComparison"] = comparison
    return evaluation


def score_candidates(
    payload: dict, embeddings: FaceEmbeddings | None = None, *, upper_body_parser: UpperGarmentParser | None = None,
) -> dict:
    return evaluate_batch(payload, embeddings, upper_body_parser=upper_body_parser).response
