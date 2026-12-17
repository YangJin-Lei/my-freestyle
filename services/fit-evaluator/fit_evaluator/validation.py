"""Small validators shared by the JSON endpoints."""

import math


class InputError(ValueError):
    """The request does not satisfy the evaluator's input contract."""


def finite_number(value: object) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def optional_number(data: dict, name: str) -> float | None:
    if name not in data:
        return None
    value = data[name]
    if not finite_number(value):
        raise InputError(f"{name} must be a finite number")
    return float(value)


def optional_anchor(data: dict, name: str) -> float | None:
    value = optional_number(data, name)
    if value is not None and not 0 <= value <= 1:
        raise InputError(f"{name} must be normalized to [0, 1]")
    return value


def optional_text(data: dict, name: str) -> str | None:
    if name not in data:
        return None
    value = data[name]
    if not isinstance(value, str):
        raise InputError(f"{name} must be a string")
    return value.strip() or None


def optional_base64(data: dict, name: str, field: str | None = None) -> str | None:
    if name not in data:
        return None
    value = data[name]
    if not isinstance(value, str) or not value.strip():
        raise InputError(f"{field or name} must be a nonempty Base64 string")
    return value
