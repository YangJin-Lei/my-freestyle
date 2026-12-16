"""Small validators shared by the two JSON endpoints."""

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


def optional_text(data: dict, name: str) -> str | None:
    if name not in data:
        return None
    value = data[name]
    if not isinstance(value, str):
        raise InputError(f"{name} must be a string")
    return value.strip() or None
