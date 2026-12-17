"""Aligned face close-ups and pairwise face fidelity metrics."""

from dataclasses import dataclass
import math

import numpy as np
from PIL import Image

from .embeddings import FaceDetection, FaceEmbeddings
from .imaging import (
    blur, candidate_items, coordinates, decode_image, largest_component, luma, ncc,
    pixels, png_base64, rgb_to_lab, working_size,
)
from .validation import InputError, optional_anchor

CROP_SIZE = 256
METRIC_SIZE = 128
FALLBACK = "fallback"
ARCFACE = "arcface"


@dataclass(frozen=True)
class FaceView:
    crop: Image.Image
    center: tuple[float, float]
    kps: np.ndarray | None
    embedding: np.ndarray | None


def _skin(rgb: np.ndarray) -> np.ndarray:
    gray = luma(rgb)
    cb = 0.5 + 0.564 * (rgb[..., 2] - gray)
    cr = 0.5 + 0.713 * (rgb[..., 0] - gray)
    return (cb >= .26) & (cb <= .518) & (cr >= .515) & (cr <= .745) & (gray > .065)


def _fallback_bbox(
    image: Image.Image, head: float | None, shoulder: float | None, center_x: float,
) -> np.ndarray:
    width, height = working_size(image.size)
    rgb = pixels(image, (width, height))
    top = min(.88, head) if head is not None else 0.0
    search_height = min(.58, max(.30, .48 * width / height))
    bottom = min(1.0, top + search_height)
    if shoulder is not None and shoulder > top + .05:
        bottom = min(bottom, shoulder)
    if head is None and shoulder is None:
        bottom = max(bottom, .50)
    left, right = max(0, round((center_x - .27) * width)), min(width, round((center_x + .27) * width))
    top_px, bottom_px = round(top * height), max(round(top * height) + 2, round(bottom * height))
    roi = rgb[top_px:bottom_px, left:right]
    mask = _skin(roi)
    component = largest_component(mask)
    if len(component):
        # Warm fabric can connect to neck pixels. A sustained increase in the
        # skin component's width marks the transition from face to shoulders.
        rows = component[:, 0]
        widths = np.bincount(rows, minlength=mask.shape[0])
        step = max(2, round(.012 * height))
        start = int(rows.min()) + max(5, round(.055 * height))
        for row in range(start, int(rows.max()) - step + 1):
            before = widths[:row].max()
            if before >= 3 and np.median(widths[row:row + step]) > 1.60 * before:
                component = component[rows < row]
                break
    if max(7, .012 * mask.size) <= len(component) < .67 * mask.size:
        ymin, xmin = np.percentile(component, 2, axis=0)
        ymax, xmax = np.percentile(component, 98, axis=0) + 1
        if ymax - ymin >= 3 and xmax - xmin >= 3:
            # Skin evidence locates the face. Include its upper contour and temples.
            padding = .10 * (ymax - ymin)
            box = np.array([left + xmin - padding, top_px + ymin - 1.5 * padding,
                            left + xmax + padding, top_px + ymax + .5 * padding])
            return box * np.array([image.width / width, image.height / height] * 2)

    # A centered texture prior still produces a usable crop when skin evidence is weak.
    gray = luma(roi)
    edge = np.abs(gray - blur(gray, 1.3))
    y, x = coordinates(gray.shape)
    expected_y = .48 if head is not None or shoulder is not None else .37
    weights = edge * np.exp(-((x - .5) / .30) ** 2 - ((y - expected_y) / .30) ** 2)
    mass = float(weights.sum())
    local_x = float((weights * x).sum()) / mass if mass > .01 else .5
    local_y = float((weights * y).sum()) / mass if mass > .01 else expected_y
    cx = (left + local_x * (right - left)) * image.width / width
    cy = (top_px + local_y * (bottom_px - top_px)) * image.height / height
    half = max(1.0, min(.19 * image.width, .36 * (bottom_px - top_px) * image.height / height))
    return np.array([cx - half, cy - half, cx + half, cy + half])


def _aligned_crop(image: Image.Image, bbox: np.ndarray, kps: np.ndarray | None) -> Image.Image:
    left, top, right, bottom = bbox
    cx, cy = (left + right) / 2, (top + bottom) / 2
    scale = 1.45 * max(right - left, bottom - top) / CROP_SIZE
    angle = 0.0
    if kps is not None:
        dx, dy = kps[1] - kps[0]
        if dx > 0 and abs(dy) <= dx:
            angle = math.atan2(dy, dx)
    a, b = scale * math.cos(angle), scale * math.sin(angle)
    half = CROP_SIZE / 2
    return image.transform(
        (CROP_SIZE, CROP_SIZE), Image.Transform.AFFINE,
        (a, -b, cx - half * (a - b), b, a, cy - half * (b + a)),
        Image.Resampling.BICUBIC, fillcolor=(126, 126, 126),
    )


def prepare_face(
    image: Image.Image, backend: FaceEmbeddings | None, head: float | None = None,
    shoulder: float | None = None, center_x: float = 0.5,
) -> FaceView:
    detection: FaceDetection | None = None
    if backend is not None:
        expected_y = head + min(.15, (shoulder - head) * .52) if (
            head is not None and shoulder is not None and shoulder > head
        ) else head + .08 if head is not None else None
        detection = backend.detect(image, expected_y, center_x)
    bbox = detection.bbox if detection is not None else _fallback_bbox(image, head, shoulder, center_x)
    kps = detection.kps if detection is not None else None
    embedding = detection.embedding if detection is not None else None
    cx = float((bbox[0] + bbox[2]) / (2 * image.width))
    cy = float((bbox[1] + bbox[3]) / (2 * image.height))
    return FaceView(_aligned_crop(image, bbox, kps), (cx, cy), kps, embedding)


def _structure(a: np.ndarray, b: np.ndarray) -> float:
    if np.array_equal(a, b):
        return 1.0
    values = []
    for scale in (0.0, 1.0, 2.2):
        x, y = (blur(a, scale), blur(b, scale)) if scale else (a, b)
        if max(float(x.std()), float(y.std())) < .012:
            values.append(math.exp(-7 * abs(float(x.mean() - y.mean()))))
            continue
        gx = np.concatenate([np.diff(x, axis=i).ravel() for i in (0, 1)])
        gy = np.concatenate([np.diff(y, axis=i).ravel() for i in (0, 1)])
        values.append(.55 * max(0.0, ncc(x, y)) + .45 * max(0.0, ncc(gx, gy)))
    return float(np.dot(values, (.50, .32, .18)))


def _tone(a: np.ndarray, b: np.ndarray, oval: np.ndarray) -> float | None:
    skin_a, skin_b = _skin(a) & oval, _skin(b) & oval
    minimum = .025 * int(oval.sum())
    if skin_a.sum() < minimum:
        return None
    common = skin_a & skin_b
    region = common if common.sum() >= .55 * skin_a.sum() else skin_a
    lab_a = np.median(rgb_to_lab(a[region]), axis=0)
    lab_b = np.median(rgb_to_lab(b[region]), axis=0)
    return float(np.linalg.norm(lab_a - lab_b))


def _lap_variance(gray: np.ndarray, oval: np.ndarray) -> float:
    lap = gray[:-2, 1:-1] + gray[2:, 1:-1] + gray[1:-1, :-2] + gray[1:-1, 2:] - 4 * gray[1:-1, 1:-1]
    return float(np.var(lap[oval[1:-1, 1:-1]]))


def _landmark_shape(kps: np.ndarray) -> np.ndarray | None:
    eye = kps[1] - kps[0]
    length = float(np.linalg.norm(eye))
    if length < 1:
        return None
    direction = eye / length
    rotation = np.column_stack((direction, (-direction[1], direction[0])))
    return ((kps - kps[:2].mean(axis=0)) @ rotation) / length


def compare_views(
    subject: FaceView, candidate: FaceView, canvas_shift: tuple[float, float] = (0.0, 0.0),
    *, allow_reframe: bool = False,
) -> dict:
    size = (METRIC_SIZE, METRIC_SIZE)
    a, b = pixels(subject.crop, size), pixels(candidate.crop, size)
    gray_a, gray_b = luma(a), luma(b)
    yy, xx = coordinates(gray_a.shape)
    oval = ((yy - .5) / .31) ** 2 + ((xx - .5) / .29) ** 2 <= 1
    center = np.s_[METRIC_SIZE // 5:-METRIC_SIZE // 5, METRIC_SIZE // 5:-METRIC_SIZE // 5]
    structure = _structure(gray_a[center], gray_b[center])
    drift = math.sqrt(max(0.0, 1 - structure)) * .5
    if subject.kps is not None and candidate.kps is not None:
        kp_a, kp_b = _landmark_shape(subject.kps), _landmark_shape(candidate.kps)
        if kp_a is not None and kp_b is not None:
            drift = min(1.0, float(np.sqrt(np.mean(np.sum((kp_a - kp_b) ** 2, axis=1)))))
    tone = _tone(a, b, oval)
    epsilon = 1e-6
    ratio = (_lap_variance(gray_b, oval) + epsilon) / (_lap_variance(gray_a, oval) + epsilon)
    warnings = []
    cosine = None
    if subject.embedding is not None and candidate.embedding is not None:
        cosine = round(float(np.clip(np.dot(subject.embedding, candidate.embedding), -1, 1)), 12)
        score = round(100 * float(np.clip((cosine - .20) / .75, 0, 1)), 1)
        verdict = "pass" if cosine >= .65 else "warn" if cosine >= .50 else "fail"
    else:
        color = math.exp(-tone / 23) if tone is not None else math.exp(
            -5 * float(np.mean(np.abs(a[oval].mean(axis=0) - b[oval].mean(axis=0))))
        )
        detail = min(ratio, 1 / ratio) ** .36
        offset = np.subtract(candidate.center, subject.center) - canvas_shift
        displacement = 1.0 if allow_reframe else math.exp(-6 * float(np.linalg.norm(offset)))
        score = round(100 * (.80 * structure + .20 * color) * (.65 + .35 * detail) * displacement, 1)
        if min(float(gray_a[oval].std()), float(gray_b[oval].std())) < .010:
            score = min(score, 50.0)
            warnings.append("face_region_unresolved")
        verdict = "pass" if score >= 78 else "warn" if score >= 60 else "fail"
    if verdict != "pass":
        warnings.append("face_identity_drift")
    if drift >= .20:
        warnings.append("face_landmark_drift")
    if tone is not None and tone >= 12:
        warnings.append("face_tone_shift")
    if ratio < .60 or ratio > 1.65:
        warnings.append("face_blur_or_oversharpen")
    result = {
        "faceEngine": ARCFACE if cosine is not None else FALLBACK,
        "faceScore": score,
        "landmarkDriftNorm": round(drift, 4),
        "toneShiftLab": round(tone, 2) if tone is not None else None,
        "sharpnessRatio": round(ratio, 4),
        "verdict": verdict,
        "warnings": warnings,
    }
    if cosine is not None:
        result["cosineSimilarity"] = cosine
    return result


def compare_faces(payload: dict, embeddings: FaceEmbeddings | None = None) -> dict:
    subject_image = decode_image(payload.get("subjectBase64"), "subjectBase64")
    head = optional_anchor(payload, "headTopY")
    shoulder = optional_anchor(payload, "anchorTopY")
    return_crops = payload.get("returnCrops", False)
    if not isinstance(return_crops, bool):
        raise InputError("returnCrops must be a boolean")
    items = candidate_items(payload)
    subject = prepare_face(subject_image, embeddings, head, shoulder)
    response = {"candidates": []}
    if return_crops:
        response["subjectCropBase64"] = png_base64(subject.crop)
    for item in items:
        image = decode_image(item.get("imageBase64"), "imageBase64")
        face = prepare_face(
            image, embeddings,
            optional_anchor(item, "headTopY") if "headTopY" in item else head,
            optional_anchor(item, "anchorTopY") if "anchorTopY" in item else shoulder,
        )
        result = {"variantIndex": item["variantIndex"], **compare_views(subject, face, allow_reframe=True)}
        if return_crops:
            result["alignedCropBase64"] = png_base64(face.crop)
        response["candidates"].append(result)
    return response
