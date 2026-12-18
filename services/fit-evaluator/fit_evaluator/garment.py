"""Color-guided and reference-difference hem measurement."""

from dataclasses import dataclass
from typing import Protocol

import numpy as np
from PIL import Image, ImageFilter

from .imaging import border_connected, coordinates, largest_component, open_mask, pixels, rgb_to_lab

COLOR_WEIGHTS = np.array([.55, 1, 1], dtype=np.float32)


class UpperGarmentParser(Protocol):
    def upper_garment_mask(self, rgb: np.ndarray) -> np.ndarray | None:
        """Return a boolean upper-garment mask at the input RGB grid size, or None."""
        ...


@dataclass(frozen=True)
class ColorPalette:
    centers: np.ndarray
    radii: np.ndarray

    def distance(self, colors: np.ndarray) -> np.ndarray:
        return np.minimum.reduce([
            np.linalg.norm(colors - center, axis=-1) / radius
            for center, radius in zip(self.centers, self.radii)
        ])

    def without_background(self, samples: np.ndarray) -> "ColorPalette | None":
        if not samples.size:
            return self
        keep = [
            np.mean(np.linalg.norm(samples - center, axis=-1) <= .8 * radius) < .50
            for center, radius in zip(self.centers, self.radii)
        ]
        return ColorPalette(self.centers[keep], self.radii[keep]) if any(keep) else None


def _color_modes(
    samples: np.ndarray, *, radius_floor: float, radius_cap: float, minimum_share: float,
) -> ColorPalette | None:
    """Find up to four color modes and estimate their radii from the local spread."""
    minimum = max(8, round(minimum_share * len(samples)))
    centers, radii = [], []
    for _ in range(4):
        if len(samples) < minimum:
            break
        bins, counts = np.unique(np.rint(samples / 8).astype(np.int16), axis=0, return_counts=True)
        seed = bins[counts.argmax()] * 8
        neighbors = np.linalg.norm(samples - seed, axis=-1) <= 13
        if neighbors.sum() < minimum:
            break
        center = np.median(samples[neighbors], axis=0)
        distances = np.linalg.norm(samples - center, axis=-1)
        spread = float(np.percentile(distances[neighbors], 90))
        radius = float(np.clip(spread + .45 * radius_floor, radius_floor, radius_cap))
        centers.append(center)
        radii.append(radius)
        samples = samples[distances > max(radius, 13)]
    return ColorPalette(np.asarray(centers), np.asarray(radii)) if centers else None


def flat_lay_foreground(
    colors: np.ndarray, *, fallback: bool = False, suppress_light_garment_shadows: bool = False,
) -> np.ndarray:
    """Separate a flat lay from border-connected Lab colors sampled at the corners."""
    y, x = coordinates(colors.shape[:2])
    border = (x < .06) | (x > .94) | (y < .06) | (y > .94)
    corners = ((x < .10) | (x > .90)) & ((y < .10) | (y > .90))
    backdrop = _color_modes(colors[corners], radius_floor=2.2, radius_cap=9, minimum_share=.12)
    if backdrop is None:
        return ~border if fallback else np.zeros(border.shape, dtype=bool)
    background = backdrop.distance(colors) <= 1.18
    if suppress_light_garment_shadows:
        core = (x >= .35) & (x <= .65) & (y >= .35) & (y <= .70)
        light = colors[..., 0]
        corner_max = float(np.percentile(light[corners], 98))
        if np.median(light[core]) > corner_max + 1.25:
            # Dark cast shadows remain backdrop. Close small gaps in the pale silhouette
            # before flooding so backdrop cannot enter through interior fabric folds.
            bright = Image.fromarray(np.uint8(light > corner_max + .40) * 255)
            closed = bright.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.MinFilter(7))
            background = np.asarray(closed) == 0
    return ~border_connected(background)


def garment_palette(image: Image.Image) -> ColorPalette | None:
    """Extract main garment colors after suppressing border-connected background."""
    scale = min(1.0, 192 / max(image.size))
    size = tuple(max(12, round(length * scale)) for length in image.size)
    colors = rgb_to_lab(pixels(image, size)) * COLOR_WEIGHTS
    y, x = coordinates(colors.shape[:2])
    border = (x < .06) | (x > .94) | (y < .06) | (y > .94)
    foreground = flat_lay_foreground(colors, fallback=True)
    foreground &= ~border
    piece = largest_component(foreground)
    if len(piece) < max(20, .035 * foreground.size):
        return None
    row, col = piece.T
    return _color_modes(colors[row, col], radius_floor=17, radius_cap=25, minimum_share=.055)


def _vertical_edges(lab: np.ndarray) -> np.ndarray:
    return np.pad(np.linalg.norm(np.diff(lab, axis=0), axis=-1), ((1, 0), (0, 0)))


def _first_run(condition: np.ndarray, steps: int) -> int | None:
    if condition.size < steps:
        return None
    starts = np.flatnonzero(np.convolve(condition, np.ones(steps, dtype=np.int32), "valid") == steps)
    return int(starts[0]) if starts.size else None


def _lock_hem(
    mask: np.ndarray, torso: np.ndarray, core: np.ndarray, edges: np.ndarray, top: int, stop: int,
) -> float | None:
    """Locate the first sustained width drop after establishing the upper torso."""
    height, width = mask.shape
    kernel = 5 if min(height, width) >= 150 else 3
    opened = open_mask((mask & torso)[top:stop], kernel) & torso[top:stop]
    horizontal = opened & core
    counts = horizontal.sum(axis=1)
    early = counts[:max(4, round(.17 * height))]
    peak_width = float(np.percentile(early, 85))
    if peak_width < max(4, .15 * int(core.sum())):
        return None
    run = max(3, round(.013 * height))
    start = _first_run(counts >= max(4, .55 * peak_width), run)
    if start is None or start > .14 * height:
        return None
    gap = _first_run(counts[start:] < max(3, .28 * peak_width), run)
    if gap is None or gap < max(3, .035 * height):
        return None
    boundary = top + start + gap
    if np.any((torso[boundary:boundary + run] & core).sum(axis=1) < .60 * core.sum()):
        return None

    # Refine near the width break, using columns supported by the shirt just above it.
    radius = max(1, round(.012 * height))
    span = horizontal[max(start, start + gap - 2 * radius):start + gap].any(axis=0)
    first = max(top + start + 1, boundary - radius)
    last = min(stop, boundary + radius + 1)
    profile = np.median(edges[first:last, :][:, span], axis=1)
    strongest = int(np.argmax(profile))
    if profile[strongest] >= max(2.3, 1.45 * float(np.median(profile))):
        boundary = first + strongest
    return boundary / height


def _has_hem_edge(edges: np.ndarray, core: np.ndarray, hem: float, floor: float) -> bool:
    """Require a local horizontal boundary across a useful share of the torso."""
    row = round(hem * edges.shape[0])
    radius = max(1, round(.012 * edges.shape[0]))
    patch = edges[max(1, row - radius):row + radius + 1, core[0]]
    # Each column gets a small vertical search window to allow a sloped hem.
    return bool(patch.size and np.mean(patch.max(axis=0) >= max(3, 1.5 * floor)) >= .45)


def _unchanged_rows(
    supported: np.ndarray, delta: np.ndarray, below_chest: np.ndarray, noise_floor: float,
) -> np.ndarray:
    count = supported.sum(axis=1)
    unchanged = (supported & (delta <= noise_floor)).sum(axis=1)
    quiet = below_chest & (count >= 3) & (unchanged >= .60 * count)
    span = np.ones(max(3, round(.013 * len(quiet))), dtype=np.int32)
    windows = np.convolve(quiet, span, "valid") == len(span)
    return np.convolve(windows, span, "full") > 0


def observe_hem(
    reference_lab: np.ndarray, candidate: np.ndarray, valid: np.ndarray, top: float,
    foot: float | None, notes: list[str], *, parser: UpperGarmentParser | None = None,
    palette: ColorPalette | None = None,
) -> float | None:
    height, _ = valid.shape
    bottom_y = min(.99, foot + .025) if foot is not None else .99
    top_px, bottom_px = round(top * height), round(bottom_y * height)
    if bottom_px - top_px < max(4, .04 * height):
        notes.append("garment_hem_torso_outside_frame")
        return None

    y, x = coordinates(valid.shape)
    background = ((x <= .18) | (x >= .82) | (y < min(.04, top)) | (y >= .975)) & valid
    torso = ((x >= .23) & (x <= .77) & ~background & valid)
    core = (x >= .32) & (x <= .68)
    candidate_lab = rgb_to_lab(candidate)
    edges = _vertical_edges(candidate_lab)

    def boundary(mask: np.ndarray) -> float | None:
        return _lock_hem(mask, torso, core, edges, top_px, bottom_px)

    if parser is not None:
        try:
            parsed = parser.upper_garment_mask(candidate)
            if isinstance(parsed, np.ndarray) and parsed.shape == valid.shape and parsed.dtype == np.bool_:
                observed = boundary(parsed)
                if observed is not None:
                    notes.append("garment_hem_method:garment_parser")
                    return observed
        except Exception:
            pass
        notes.append("garment_parser_unavailable")

    color_delta = candidate_lab - reference_lab
    perimeter = color_delta[background]
    offset = np.median(perimeter, axis=0) if perimeter.size else np.zeros(3)
    residual = np.linalg.norm(perimeter - offset, axis=-1)
    noise = float(np.median(residual)) if residual.size else 0.0
    mad = float(np.median(np.abs(residual - noise))) if residual.size else 0.0
    if float(np.linalg.norm(offset)) > 25 or noise > 13:
        notes.append("garment_hem_uncertain_due_to_background_change")
        return None
    delta = np.linalg.norm(color_delta - offset, axis=-1)
    threshold = max(2.8, noise + 2.6 * mad + 1.4)
    colors = candidate_lab * COLOR_WEIGHTS
    seed = (y >= top + .025) & (y <= top + .145) & (x >= .39) & (x <= .61) & torso

    changed_seed = seed & (delta >= threshold)
    strong_threshold = threshold
    if changed_seed.any():
        strong_threshold = max(threshold, min(18, .32 * float(np.median(delta[changed_seed]))))
    changed = delta >= strong_threshold
    local_palette = _color_modes(colors[changed_seed], radius_floor=12, radius_cap=21, minimum_share=.10)
    if local_palette is not None:
        distance = local_palette.distance(colors)
        compatible = distance <= 1.15
        edge_gain = np.maximum(0.0, edges - .55 * _vertical_edges(reference_lab))
        weak = (delta >= threshold) | ((delta >= .60 * threshold) & (edge_gain >= 2.8))
        shaded_body = (delta >= .45 * threshold) & (distance <= .45)
        changed |= (weak & compatible) | shaded_body
    diff = boundary(changed)

    if palette is not None and seed.any():
        filtered = palette.without_background(colors[background])
        if filtered is None or len(filtered.centers) != len(palette.centers):
            notes.append("hem_gate:background_palette_overlap")
        if filtered is not None:
            affinity = np.clip(1.4 - filtered.distance(colors), 0, 1)
            background_affinity = float(np.median(affinity[background])) if background.any() else 0.0
            if float(np.median(affinity[seed])) >= max(.30, background_affinity + .12):
                change = np.minimum(1, delta / (2 * threshold))
                guided = (.70 * affinity + .30 * change >= .53) & (affinity >= .33)
                raw_hem = boundary(guided)
                color = raw_hem
                noise_floor = min(6.0, threshold)
                supported = guided & torso & core
                # Retain genuinely same-color garments when there is no change
                # evidence in the upper garment. Otherwise a sustained quiet
                # region below it cannot extend the foreground by color alone.
                changed_chest = float(np.median(delta[seed])) > threshold
                if changed_chest or diff is not None:
                    reject = _unchanged_rows(supported, delta, y[:, 0] > top + .145, noise_floor)
                    if reject.any():
                        color = boundary(guided & ~(reject[:, None] & (delta <= noise_floor)))
                if raw_hem != color:
                    notes.append("hem_gate:unchanged_lower_garment")

                # Inspect the ungated extension too. The gate can pull the
                # color edge closer without reliably locating the actual seam.
                if diff is not None and raw_hem is not None and raw_hem - diff > .08:
                    first = min(height, round((diff + .012) * height))
                    last = min(height, round(raw_hem * height))
                    extension = delta[first:last][supported[first:last]]
                    if (
                        extension.size and float(np.median(extension)) <= noise_floor
                        and _has_hem_edge(edges, core, diff, noise_floor)
                    ):
                        color = None
                        notes.append("hem_fallback:unchanged_lower_garment")
                if color is not None:
                    notes.append("garment_hem_method:garment_guided")
                    return color
            else:
                notes.append("hem_gate:palette_lacks_torso_contrast")

    if diff is None:
        notes.append("garment_hem_boundary_uncertain" if (changed & torso).any() else "garment_hem_change_not_detected")
    else:
        notes.append("garment_hem_method:diff_profile")
    return diff
