"""High-resolution annotated evaluation contact sheets."""

import math
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

from .embeddings import FaceEmbeddings
from .garment import UpperGarmentParser
from .imaging import png_bytes
from .scoring import evaluate_batch
from .validation import InputError

MARGIN = 24
GAP = 16
PANEL_WIDTH = 600
GALLERY_HEIGHT = 768
FACE_HEIGHT = 357
TARGET_COLOR = "#54f486"
OBSERVED_COLOR = "#ff9e49"


def _font(size: int, bold: bool = False):
    windows = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    names = ("DejaVuSans-Bold.ttf", windows / "segoeuib.ttf") if bold else (
        "DejaVuSans.ttf", windows / "segoeui.ttf",
    )
    for name in names:
        try:
            return ImageFont.truetype(str(name), size)
        except OSError:
            continue
    # Pillow 10.1+ provides a scalable bundled font.
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _number(value: float | None, places: int = 1) -> str:
    return "n/a" if value is None else f"{value:.{places}f}"


def _guide(draw: ImageDraw.ImageDraw, x1: int, y: int, x2: int, color: str, dashed: bool):
    spans = ((x, min(x + 17, x2)) for x in range(x1, x2, 29)) if dashed else ((x1, x2),)
    for left, right in spans:
        draw.line((left, y, right, y), fill="#161a20", width=8)
        draw.line((left, y, right, y), fill=color, width=4)


def render_contact_sheet(
    payload: dict, embeddings: FaceEmbeddings | None = None, *, upper_body_parser: UpperGarmentParser | None = None,
) -> bytes:
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not 1 <= len(candidates) <= 12:
        raise InputError("contact-sheet requires 1 to 12 candidates")
    stage = payload.get("stage", "apparel")
    evaluated = evaluate_batch(
        {**payload, "stage": stage}, embeddings, upper_body_parser=upper_body_parser, include_sheet=True,
    )
    scores = evaluated.response["scores"]
    garment = evaluated.garment_image
    labels = [
        "Candidate A" if score["variantIndex"] == 0 else "Candidate B" if score["variantIndex"] == 1
        else f"Candidate {score['variantIndex']:g}"
        for score in scores
    ]
    gallery = [("Subject", evaluated.subject_image, None, None)]
    if garment is not None:
        gallery.append(("Garment", garment, None, None))
    gallery.extend(
        (label, panel.image, panel.target, score.get("observedBottomY"))
        for label, panel, score in zip(labels, evaluated.panels, scores)
    )

    faces = [("Subject", evaluated.subject_crop, None, None)]
    faces.extend(
        (label, panel.face_crop, score, panel.face_verdict)
        for label, panel, score in zip(labels, evaluated.panels, scores)
    )
    columns = min(4, len(gallery))
    gallery_rows, face_rows = math.ceil(len(gallery) / columns), math.ceil(len(faces) / columns)
    width = 2 * MARGIN + columns * PANEL_WIDTH + (columns - 1) * GAP
    face_top = MARGIN + 48 + gallery_rows * (GALLERY_HEIGHT + GAP) + 60
    height = face_top + face_rows * (FACE_HEIGHT + GAP) + MARGIN - GAP
    sheet = Image.new("RGB", (width, height), "#0e141c")
    draw = ImageDraw.Draw(sheet)
    heading, title, regular = _font(30, True), _font(23, True), _font(18)
    draw.text((MARGIN, MARGIN), "Try-on Evaluation", font=heading, fill="#f2f6fc")

    for index, (label, image, target, observed) in enumerate(gallery):
        col, row = index % columns, index // columns
        x, y = MARGIN + col * (PANEL_WIDTH + GAP), MARGIN + 48 + row * (GALLERY_HEIGHT + GAP)
        draw.rounded_rectangle((x, y, x + PANEL_WIDTH, y + GALLERY_HEIGHT), radius=14, fill="#18222e")
        draw.text((x + 16, y + 12), label, font=title, fill="#f2f6fc")
        has_guides = target is not None or observed is not None
        photo_width = PANEL_WIDTH - (32 if label == "Garment" else 164)
        photo = ImageOps.contain(image, (photo_width, 704), Image.Resampling.LANCZOS)
        px = x + 16 + (photo_width - photo.width) // 2
        py = y + 48 + (704 - photo.height) // 2
        sheet.paste(photo, (px, py))
        if has_guides:
            # Draw the solid measurement first so the dashed target remains visible on overlap.
            for value, color, dashed in ((observed, OBSERVED_COLOR, False), (target, TARGET_COLOR, True)):
                if value is not None and 0 <= value <= 1:
                    row_y = py + round(value * (photo.height - 1))
                    if dashed and observed is not None and abs(observed - value) * photo.height < 4:
                        for dash_x in range(px, px + photo.width, 29):
                            draw.line((dash_x, row_y, min(dash_x + 17, px + photo.width - 1), row_y), fill=color, width=3)
                    else:
                        _guide(draw, px, row_y, px + photo.width - 1, color, dashed)
            legend_x = x + PANEL_WIDTH - 128
            for line, name, value, color, dashed in (
                (0, "Target hem", target, TARGET_COLOR, True),
                (1, "Observed hem", observed, OBSERVED_COLOR, False),
            ):
                legend_y = y + 96 + line * 86
                _guide(draw, legend_x, legend_y, legend_x + 84, color, dashed)
                draw.text((legend_x, legend_y + 12), name, fill="#eef3fb", font=regular)
                draw.text((legend_x, legend_y + 36), _number(value, 3), fill=color, font=regular)

    draw.text((MARGIN, face_top - 48), "1:1 Face Fidelity Strip", font=heading, fill="#f2f6fc")
    for index, (label, crop, score, face_verdict) in enumerate(faces):
        col, row = index % columns, index // columns
        x, y = MARGIN + col * (PANEL_WIDTH + GAP), face_top + row * (FACE_HEIGHT + GAP)
        draw.rounded_rectangle((x, y, x + PANEL_WIDTH, y + FACE_HEIGHT), radius=14, fill="#18222e")
        draw.text((x + 16, y + 10), label, font=title, fill="#f2f6fc")
        sheet.paste(crop, (x + (PANEL_WIDTH - crop.width) // 2, y + 42))
        if score is not None:
            values = (
                ("Overall", _number(score["overall"])), ("Face", _number(score["faceStability"])),
                ("Cosine", _number(score.get("faceCosineSimilarity"), 3)), ("Verdict", face_verdict),
            )
            for i, (name, value) in enumerate(values):
                metric_x = x + 15 + i * 145
                draw.text((metric_x, y + 306), name, font=regular, fill="#bac8db")
                draw.text((metric_x, y + 329), value, font=regular, fill="#f2f6fc")
    return png_bytes(sheet)
