"""Build a bounded, translucent flat-lay reference at calibrated image coordinates."""

import numpy as np
from PIL import Image, ImageFilter

from .garment import COLOR_WEIGHTS, flat_lay_foreground
from .imaging import decode_image, largest_component, pixels, png_base64, rgb_to_lab
from .validation import InputError, optional_anchor


def _cutout(garment: Image.Image) -> Image.Image:
    if garment.mode == "RGBA":
        mask = garment.getchannel("A")
    else:
        scale = min(1, 448 / max(garment.size))
        size = tuple(max(1, round(edge * scale)) for edge in garment.size)
        colors = rgb_to_lab(pixels(garment, size)) * COLOR_WEIGHTS
        foreground = flat_lay_foreground(colors, suppress_light_garment_shadows=True)
        component = largest_component(foreground)
        if not .035 * foreground.size <= len(component) <= .94 * foreground.size:
            raise InputError("could not separate the flat-lay garment from its background")
        clean = np.zeros(foreground.shape, dtype=np.uint8)
        clean[tuple(component.T)] = 255
        mask = Image.fromarray(clean).resize(garment.size, Image.Resampling.BILINEAR)
    bounds = mask.point(lambda a: 255 if a >= 32 else 0).getbbox()
    if bounds is None:
        raise InputError("garment foreground is empty")
    left, top, right, bottom = bounds
    # Fit the torso hem to bottomY even when the ends of the sleeves hang slightly lower.
    center, span = (left + right) // 2, max(1, (right - left) // 10)
    center_mask = np.asarray(mask.crop((center - span, top, center + span, bottom)))
    hem_rows = np.flatnonzero(np.mean(center_mask >= 96, axis=1) >= .5)
    if hem_rows.size:
        bounds = (left, top, right, top + int(hem_rows[-1]) + 1)
    piece = garment.crop(bounds).convert("RGBA")
    piece.putalpha(mask.crop(bounds))
    return piece


def compose_visual_guide(payload: dict) -> dict:
    anchor = payload.get("anchor")
    if not isinstance(anchor, dict):
        raise InputError("anchor must be an object")
    left, top, right, bottom = (optional_anchor(anchor, key) for key in ("leftX", "topY", "rightX", "bottomY"))
    if None in (left, top, right, bottom) or left >= right or top >= bottom:
        raise InputError("anchor must have ordered, normalized edges")
    opacity = optional_anchor(payload, "opacity")
    if opacity == 0:
        raise InputError("opacity must be greater than zero")
    subject = decode_image(payload.get("subjectBase64"), "subjectBase64")
    width, height = subject.size
    x0, y0, x1, y1 = round(left * width), round(top * height), round(right * width), round(bottom * height)
    if x1 - x0 < 2 or y1 - y0 < 2:
        raise InputError("anchor is too small for this subject image")
    garment = decode_image(payload.get("garmentBase64"), "garmentBase64", preserve_alpha=True)
    # Fit both calibrated axes together to retain relative sleeve geometry.
    piece = _cutout(garment).resize((x1 - x0, y1 - y0), Image.Resampling.LANCZOS)
    alpha = piece.getchannel("A").filter(ImageFilter.GaussianBlur(.85))
    alpha = alpha.point(lambda value: round(value * (opacity if opacity is not None else .92)))
    # Paste only inside the calibrated rectangle. The neckline and feet stay intact outside it.
    subject.paste(piece, (x0, y0), alpha)
    return {"mime": "image/png", "width": width, "height": height, "imageBase64": png_base64(subject)}
