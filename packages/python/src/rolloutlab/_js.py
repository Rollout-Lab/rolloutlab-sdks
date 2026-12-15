"""JavaScript value semantics that evaluation depends on.

Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Operators there use JS
coercions such as ``String(x)`` and ``Number(x)``, so this module reproduces them for the JSON values a
context or flag can hold. Every SDK must give the same answer as core.
"""

from __future__ import annotations

import math
import re
from functools import lru_cache
from typing import Any, Optional, Pattern


class _Missing:
    """An absent attribute, which JS sees as ``undefined`` (unlike an explicit ``null``)."""

    _instance: Optional[_Missing] = None

    def __new__(cls) -> _Missing:
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __repr__(self) -> str:
        return "undefined"

    def __bool__(self) -> bool:
        return False


MISSING: Any = _Missing()


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _to_float(v: Any) -> float:
    try:
        return float(v)
    except OverflowError:
        return math.inf if v > 0 else -math.inf


def js_number_to_string(d: float) -> str:
    """JS ``Number.prototype.toString()``: shortest round-trip digits, fixed below 1e21 and from 1e-6."""
    if math.isnan(d):
        return "NaN"
    if math.isinf(d):
        return "Infinity" if d > 0 else "-Infinity"
    if d == 0:
        return "0"
    negative = d < 0
    # repr() gives the shortest digits that round-trip, like JS; only the layout differs.
    s = repr(abs(d))
    exp = 0
    if "e" in s:
        s, e = s.split("e")
        exp = int(e)
    int_part, _, frac = s.partition(".")
    digits = int_part + frac
    n = len(int_part) + exp  # position of the decimal point within `digits`
    stripped = digits.lstrip("0")
    n -= len(digits) - len(stripped)
    digits = stripped.rstrip("0")
    if not digits:
        return "0"
    k = len(digits)
    if k <= n <= 21:
        out = digits + "0" * (n - k)
    elif 0 < n <= 21:
        out = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        out = "0." + "0" * -n + digits
    else:
        e1 = n - 1
        sign = "-" if e1 < 0 else "+"
        out = (digits if k == 1 else digits[0] + "." + digits[1:]) + "e" + sign + str(abs(e1))
    return "-" + out if negative else out


def js_string(value: Any) -> str:
    """JS ``String(value)``."""
    if value is MISSING:
        return "undefined"
    if value is None:
        return "null"
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        if abs(value) < 2**53:
            return str(value)
        return js_number_to_string(_to_float(value))
    if isinstance(value, float):
        return js_number_to_string(value)
    if isinstance(value, (list, tuple)):
        return ",".join("" if e is None or e is MISSING else js_string(e) for e in value)
    return "[object Object]"


# What String.prototype.trim() removes: WhiteSpace and LineTerminator in ECMAScript.
_JS_WS = "\t\n\v\f\r                  　﻿"


def js_trim(s: str) -> str:
    return s.strip(_JS_WS)


_DECIMAL = re.compile(r"[+-]?(?:Infinity|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)")
_RADIX = re.compile(r"0([xXoObB])([0-9a-fA-F]+)")


def js_number(value: Any) -> float:
    """JS ``Number(value)``."""
    if value is MISSING:
        return math.nan
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return _to_float(value)
    if isinstance(value, str):
        s = js_trim(value)
        if not s:
            return 0.0
        if _DECIMAL.fullmatch(s):
            if s.endswith("Infinity"):
                return -math.inf if s.startswith("-") else math.inf
            return float(s)
        m = _RADIX.fullmatch(s)
        if m:
            radix = {"x": 16, "o": 8, "b": 2}[m.group(1).lower()]
            try:
                return _to_float(int(m.group(2), radix))
            except ValueError:
                return math.nan
        return math.nan
    if isinstance(value, (list, tuple)):
        return js_number(js_string(value))
    return math.nan


def js_typeof(value: Any) -> str:
    """JS ``typeof`` for JSON values."""
    if value is MISSING:
        return "undefined"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    return "object"


def js_truthy(value: Any) -> bool:
    """JS truthiness for JSON values."""
    if value is None or value is MISSING:
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0 and not (isinstance(value, float) and math.isnan(value))
    if isinstance(value, str):
        return len(value) > 0
    return True


def js_strict_equals(a: Any, b: Any) -> bool:
    """JS ``===`` for JSON values (objects and arrays compare by identity)."""
    if _is_number(a) and _is_number(b):
        return _to_float(a) == _to_float(b)
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    if isinstance(a, bool) and isinstance(b, bool):
        return a == b
    return a is b


def js_max0(x: Any) -> float:
    """JS ``Math.max(0, x)`` with ``Number`` coercion (NaN stays NaN)."""
    n = js_number(x)
    if math.isnan(n):
        return n
    return n if n > 0 else 0.0


# --- Regular expressions -------------------------------------------------------------------------
# The `matches` operator runs a JavaScript RegExp. Python's `re` is close; this translates the
# differences that change results for ordinary patterns.

_JS_SPACE_CLASS = r"\t\n\v\f\r    -     　﻿"


def _translate_js_regex(src: str) -> str:
    out = []
    i = 0
    in_class = False
    n = len(src)
    while i < n:
        c = src[i]
        if c == "\\" and i + 1 < n:
            nxt = src[i + 1]
            if nxt == "s":
                out.append(_JS_SPACE_CLASS if in_class else "[" + _JS_SPACE_CLASS + "]")
            elif nxt == "S":
                if in_class:
                    raise ValueError("\\S inside a class is not supported")
                out.append("[^" + _JS_SPACE_CLASS + "]")
            elif nxt == "k" and src.startswith("<", i + 2):
                end = src.index(">", i + 3)
                out.append("(?P=" + src[i + 3 : end] + ")")
                i = end + 1
                continue
            elif nxt in "AZzGQEaN" or nxt == "U":
                # Python escapes that JS reads as the plain letter (identity escapes)
                out.append(re.escape(nxt))
            else:
                out.append(c + nxt)
            i += 2
            continue
        if in_class:
            if c == "]":
                in_class = False
            elif c == "[":
                out.append("\\[")
                i += 1
                continue
            out.append(c)
            i += 1
            continue
        if c == "[":
            if src.startswith("[^]", i):
                out.append(r"[\s\S]")
                i += 3
                continue
            if src.startswith("[]", i):
                out.append("(?!)")
                i += 2
                continue
            in_class = True
            out.append(c)
            i += 1
            continue
        if c == "$":
            out.append(r"\Z")  # JS $ (no m flag) is end of input only
            i += 1
            continue
        if c == "(" and src.startswith("(?<", i) and not src.startswith("(?<=", i) and not src.startswith("(?<!", i):
            out.append("(?P<")
            i += 3
            continue
        if c == "(" and src.startswith("(?P", i):
            raise ValueError("not a JavaScript group")
        out.append(c)
        i += 1
    return "".join(out)


@lru_cache(maxsize=512)
def compile_js_regex(src: str) -> Optional[Pattern[str]]:
    """Compiles a JavaScript pattern (no flags) for ``re.search``. None if JS would reject it."""
    try:
        # ASCII: JS \d, \w and \b are ASCII-only. \s is translated to the JS whitespace set above.
        return re.compile(_translate_js_regex(src), re.ASCII)
    except (re.error, ValueError, IndexError):
        return None
