"""Image decoding and NumPy/Pillow primitives for visual scoring."""

import base64
import binascii
import io
import math

import numpy as np
from PIL import Image, ImageFilter, ImageOps

from .validation import InputError

MAX_IMAGE_PIXELS = 32_000_000
WORKING_EDGE = 384


def decode_image(value: object, field: str) -> Image.Image:
    if not isinstance(value, str):
        raise InputError(f"{field} must be a Base64 string")
    if value[:5].lower() == "data:":
        header, _, value = value.partition(",")
        if not header.lower().startswith("data:image/") or not header.lower().endswith(";base64"):
            raise InputError(f"{field} must be an image Base64 data URI")
    try:
        binary = base64.b64decode("".join(value.split()), validate=True)
        with Image.open(io.BytesIO(binary)) as image:
            if image.width * image.height > MAX_IMAGE_PIXELS:
                raise InputError(f"{field} exceeds the decoded image pixel limit")
            oriented = ImageOps.exif_transpose(image)
            if "A" in oriented.getbands() or "transparency" in oriented.info:
                rgba = oriented.convert("RGBA")
                background = Image.new("RGB", rgba.size, "white")
                background.paste(rgba, mask=rgba.getchannel("A"))
                return background
            return oriented.convert("RGB")
    except (binascii.Error, OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise InputError(f"{field} is not a valid Base64 image") from error
    except ValueError as error:
        if isinstance(error, InputError):
            raise
        raise InputError(f"{field} is not a valid Base64 image") from error


def working_size(size: tuple[int, int]) -> tuple[int, int]:
    width, height = size
    scale = min(1.0, WORKING_EDGE / max(width, height))
    return max(24, round(width * scale)), max(24, round(height * scale))


def pixels(image: Image.Image, size: tuple[int, int]) -> np.ndarray:
    return np.asarray(image.resize(size, Image.Resampling.LANCZOS), dtype=np.float32) / 255


def coordinates(shape: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    height, width = shape
    return (np.arange(height)[:, None] + 0.5) / height, (np.arange(width)[None, :] + 0.5) / width


def luma(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def blur(gray: np.ndarray, radius: float) -> np.ndarray:
    image = Image.fromarray(np.uint8(np.clip(gray * 255 + 0.5, 0, 255)))
    return np.asarray(image.filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32) / 255


def ncc(left: np.ndarray, right: np.ndarray) -> float:
    left = left - left.mean()
    right = right - right.mean()
    energy = math.sqrt(float(np.sum(left * left)) * float(np.sum(right * right)))
    return float(np.clip(np.sum(left * right) / energy, -1, 1)) if energy > 1e-8 else 0.0


def register(ref: np.ndarray, cand: np.ndarray, mask: np.ndarray) -> tuple[int, int, bool]:
    """Estimate translation from signed band-pass texture in static image regions."""
    height, width = ref.shape
    limit = max(2, round(min(width, height) * 0.12))
    ref_band = blur(ref, 1.1) - blur(ref, 3.8)
    cand_band = blur(cand, 1.1) - blur(cand, 3.8)
    y, x = np.where(mask)
    interior = (y >= limit) & (y < height - limit) & (x >= limit) & (x < width - limit)
    y, x = y[interior], x[interior]
    stride = max(1, math.ceil(len(y) / 3200))
    y, x = y[::stride], x[::stride]
    if len(y) < 32 or float(np.std(ref_band[y, x])) < 0.005:
        return 0, 0, False
    signature = ref_band[y, x]

    def similarity(dy: int, dx: int) -> float:
        return ncc(signature, cand_band[y + dy, x + dx]) - 0.025 * math.hypot(dy, dx) / limit

    at_zero = similarity(0, 0)
    if at_zero >= 0.93:
        return 0, 0, True
    step = max(1, limit // 8)
    offsets = sorted(set(range(-limit, limit + 1, step)) | {0, limit})
    _, dy, dx = max((similarity(dy, dx), dy, dx) for dy in offsets for dx in offsets)
    best, dy, dx = max(
        (similarity(row, col), row, col)
        for row in range(max(-limit, dy - step + 1), min(limit, dy + step - 1) + 1)
        for col in range(max(-limit, dx - step + 1), min(limit, dx + step - 1) + 1)
    )
    if best >= 0.48 and best > at_zero + 0.07:
        return dy, dx, True
    return 0, 0, at_zero >= 0.48


def align(rgb: np.ndarray, dy: int, dx: int) -> tuple[np.ndarray, np.ndarray]:
    height, width = rgb.shape[:2]
    y = np.arange(height) + dy
    x = np.arange(width) + dx
    valid = ((y >= 0) & (y < height))[:, None] & ((x >= 0) & (x < width))[None, :]
    return rgb[np.ix_(y.clip(0, height - 1), x.clip(0, width - 1))], valid


def block_similarity(ref: np.ndarray, cand: np.ndarray, mask: np.ndarray, pose: bool) -> float:
    """Compare luminance structure and RGB color in masked, non-overlapping tiles."""
    height, width = mask.shape
    tiles = []
    edge = max(6, round(min(height, width) / 10))
    for y in range(0, height, edge):
        for x in range(0, width, edge):
            region = np.s_[y:y + edge, x:x + edge]
            selected = mask[region]
            count = int(selected.sum())
            if count < 6:
                continue
            left, right = ref[region][selected], cand[region][selected]
            lgray, rgray = luma(left), luma(right)
            lmean, rmean = lgray.mean(), rgray.mean()
            la, ra = lgray - lmean, rgray - rmean
            light = (2 * lmean * rmean + 0.01**2) / (lmean**2 + rmean**2 + 0.01**2)
            shape = (2 * np.mean(la * ra) + 0.03**2) / (np.mean(la**2 + ra**2) + 0.03**2)
            ssim = float(np.clip(light * shape, 0, 1))
            color_error = np.mean(np.abs(left.mean(axis=0) - right.mean(axis=0)))
            if pose:
                color = math.exp(-6.0 * float(color_error))
                score = 0.18 * ssim + 0.82 * color
            else:
                pixel_error = np.mean(np.abs(left - right))
                color = math.exp(-7.5 * float(0.6 * color_error + 0.4 * pixel_error))
                score = 0.50 * ssim + 0.50 * color
            tiles.append((score, count))

    if not tiles:
        return 0.5
    if pose:
        # A moving arm or leg can obscure a few border blocks without a background edit.
        tiles = sorted(tiles)[len(tiles) // 6:]
    return sum(score * count for score, count in tiles) / sum(count for _, count in tiles)


def sharpness(gray: np.ndarray) -> float:
    """High-frequency detail relative to nearby coarse contrast."""
    fine = gray - blur(gray, 1.05)
    coarse = gray - blur(gray, 3.0)
    return float(np.sqrt(np.mean(fine**2) / (np.mean(coarse**2) + 0.0001)))
