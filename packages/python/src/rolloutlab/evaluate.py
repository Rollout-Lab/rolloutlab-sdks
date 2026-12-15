"""Port of ``packages/core/src/evaluate.ts``.

Keep the two in step: the shared cases generated from core (``sdk_cases.json``) must keep passing.
Flags are evaluated as decoded JSON (the ``/sdk/v1/flags`` payload) rather than typed models, so
malformed configs behave exactly as they do in core instead of failing to parse.
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

from ._hash import bucket
from ._js import (
    MISSING,
    compile_js_regex,
    js_max0,
    js_number,
    js_strict_equals,
    js_string,
    js_trim,
    js_truthy,
)
from .types import (
    FALLTHROUGH,
    FLAG_NOT_FOUND,
    MALFORMED_FLAG,
    OFF,
    RULE_MATCH,
    TARGET_MATCH,
    Context,
    EvalReason,
    EvalResult,
)

__all__ = ["evaluate", "evaluate_all", "clause_matches"]


class _Malformed(Exception):
    pass


def _get(obj: Any, key: str) -> Any:
    return obj[key] if isinstance(obj, dict) and key in obj else MISSING


def _attr(ctx: Mapping[str, Any], path: str) -> Any:
    if path in ctx:
        return ctx[path]
    # dotted paths: "account.plan"
    cur: Any = ctx
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list):
            if part == "length":
                cur = len(cur)
            elif part.isdigit() and part.isascii() and str(int(part)) == part and int(part) < len(cur):
                cur = cur[int(part)]
            else:
                return MISSING
        else:
            return MISSING
    return cur


_SEMVER = re.compile(r"v?([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+))?")


def _parse_semver(v: Any) -> Optional[Tuple[float, float, float]]:
    if not isinstance(v, str):
        return None
    m = _SEMVER.match(js_trim(v))
    if not m:
        return None
    return (float(m.group(1)), float(m.group(2) or 0), float(m.group(3) or 0))


def _cmp_semver(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> float:
    for x, y in zip(a, b):
        if x != y:
            return x - y
    return 0


def _loose_in(actual: Any, expected: Any) -> bool:
    return js_strict_equals(actual, expected) or js_string(actual) == js_string(expected)


def _match_one(op: Any, actual: Any, expected: Any) -> bool:
    if op == "in":
        return _loose_in(actual, expected)
    if op == "notIn":
        return not _loose_in(actual, expected)
    if op == "contains":
        return isinstance(actual, str) and js_string(expected) in actual
    if op == "startsWith":
        return isinstance(actual, str) and actual.startswith(js_string(expected))
    if op == "endsWith":
        return isinstance(actual, str) and actual.endswith(js_string(expected))
    if op == "matches":
        if not isinstance(actual, str):
            return False
        pattern = compile_js_regex(js_string(expected))
        return pattern is not None and pattern.search(actual) is not None
    if op == "lt":
        return js_number(actual) < js_number(expected)
    if op == "lte":
        return js_number(actual) <= js_number(expected)
    if op == "gt":
        return js_number(actual) > js_number(expected)
    if op == "gte":
        return js_number(actual) >= js_number(expected)
    if op in ("semverEq", "semverLt", "semverGt"):
        a = _parse_semver(actual)
        b = _parse_semver(expected)
        if a is None or b is None:
            return False
        c = _cmp_semver(a, b)
        return c == 0 if op == "semverEq" else (c < 0 if op == "semverLt" else c > 0)
    if op == "exists":
        return actual is not None and actual is not MISSING
    return False


def _list(v: Any) -> List[Any]:
    if isinstance(v, list):
        return v
    raise _Malformed("expected a list")


def clause_matches(clause: Mapping[str, Any], ctx: Context) -> bool:
    """Whether one targeting clause matches ``ctx``."""
    op = clause.get("op")
    actual = _attr(ctx, js_string(_get(clause, "attribute")))
    if op == "exists":
        result = _match_one("exists", actual, None)
    elif actual is MISSING:
        result = op == "notIn"
    elif op == "notIn":
        values = actual if isinstance(actual, list) else [actual]
        expected = _list(clause.get("values"))
        result = all(_match_one("notIn", a, v) for a in values for v in expected)
    else:
        # arrays in context match if any element matches any value
        values = actual if isinstance(actual, list) else [actual]
        expected = _list(clause.get("values"))
        result = any(_match_one(op, a, v) for a in values for v in expected)
    return not result if js_truthy(_get(clause, "negate")) else result


def _resolve_serve(serve: Any, flag: Mapping[str, Any], ctx: Context) -> Tuple[Any, bool]:
    if not isinstance(serve, dict):
        raise _Malformed("serve must be an object")
    if "variation" in serve:
        return serve["variation"], False
    rollout = _list(serve.get("rollout"))
    for w in rollout:
        if not isinstance(w, dict):
            raise _Malformed("rollout entries must be objects")
    total = 0.0
    for w in rollout:
        total += js_max0(_get(w, "weight"))
    if total <= 0:  # NaN carries on, as in JS
        return None, False
    by = serve.get("bucketBy")
    bv = _attr(ctx, js_string("key" if by is None else by))
    bucket_value = js_string(_attr(ctx, "key")) if bv is None or bv is MISSING else js_string(bv)
    seed = serve.get("seed")
    if seed is None:
        seed = flag.get("salt")
    if seed is None:
        seed = flag.get("key", MISSING)
    b = bucket(js_string(seed), bucket_value) * total
    acc = 0.0
    for w in rollout:
        acc += js_max0(_get(w, "weight"))
        if b < acc:
            return _get(w, "variation"), True
    if not rollout:
        raise _Malformed("empty rollout")
    return _get(rollout[-1], "variation"), True


def _version(flag: Mapping[str, Any]) -> Optional[int]:
    v = _get(flag.get("config"), "version")
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v)
    return None


def _key(flag: Mapping[str, Any]) -> str:
    return js_string(flag.get("key", MISSING))


def _result(flag: Mapping[str, Any], variation_key: Any, reason: EvalReason, fallback: Any) -> EvalResult:
    for v in _list(flag.get("variations")):
        vk = _get(v, "key")
        if js_strict_equals(vk, variation_key):
            value = _get(v, "value")
            return EvalResult(
                flag_key=_key(flag),
                # A variation with no `value` serves undefined in JS, which JSON turns into null.
                value=None if value is MISSING else value,
                variation=vk if isinstance(vk, str) else js_string(vk),
                reason=reason,
                version=_version(flag),
            )
    return EvalResult(
        flag_key=_key(flag),
        value=fallback,
        variation=None,
        reason=EvalReason.error(MALFORMED_FLAG),
        version=_version(flag),
    )


def _entries(m: Dict[Any, Any]) -> List[Tuple[Any, Any]]:
    """JS ``Object.entries`` order: integer-like keys ascending first, then insertion order."""
    ints: List[Tuple[int, Any, Any]] = []
    rest: List[Tuple[Any, Any]] = []
    for k, v in m.items():
        s = str(k)
        if s.isdigit() and s.isascii() and str(int(s)) == s and int(s) < 4294967295:
            ints.append((int(s), k, v))
        else:
            rest.append((k, v))
    ints.sort(key=lambda t: t[0])
    return [(k, v) for _, k, v in ints] + rest


def _rule_id(rid: Any) -> Optional[str]:
    return None if rid is None or rid is MISSING else js_string(rid)


def evaluate(flag: Optional[Mapping[str, Any]], ctx: Context, fallback: Any = None) -> EvalResult:
    """Evaluate one flag (a decoded ``FlagSnapshot`` from ``/sdk/v1/flags``) for one context.

    Pure and synchronous. Never raises: a flag that can't be evaluated returns ``fallback`` with an
    ``ERROR`` / ``MALFORMED_FLAG`` reason.
    """
    if flag is None:
        return EvalResult(flag_key="", value=fallback, variation=None, reason=EvalReason.error(FLAG_NOT_FOUND))
    try:
        cfg = flag.get("config")
        if not isinstance(cfg, dict):
            raise _Malformed("missing config")
        if not js_truthy(_get(cfg, "enabled")):
            return _result(flag, _get(cfg, "offVariation"), EvalReason(OFF), fallback)

        targets = cfg.get("targets")
        if targets is not None:
            if not isinstance(targets, dict):
                raise _Malformed("targets must be an object")
            key = ctx.get("key", MISSING)
            for variation, keys in _entries(targets):
                if any(js_strict_equals(k, key) for k in _list(keys)):
                    return _result(flag, variation, EvalReason(TARGET_MATCH), fallback)

        rules = cfg.get("rules")
        if rules is not None:
            for rule in _list(rules):
                if not isinstance(rule, dict):
                    raise _Malformed("rule must be an object")
                clauses = _list(rule.get("clauses"))
                matched = True
                for c in clauses:
                    if not isinstance(c, dict):
                        raise _Malformed("clause must be an object")
                    if not clause_matches(c, ctx):
                        matched = False
                        break
                if matched:
                    variation, in_rollout = _resolve_serve(rule.get("serve"), flag, ctx)
                    reason = EvalReason(RULE_MATCH, rule_id=_rule_id(_get(rule, "id")), in_rollout=in_rollout)
                    return _result(flag, variation, reason, fallback)

        variation, in_rollout = _resolve_serve(cfg.get("fallthrough"), flag, ctx)
        return _result(flag, variation, EvalReason(FALLTHROUGH, in_rollout=in_rollout), fallback)
    except Exception:
        key = flag.get("key")
        return EvalResult(
            flag_key=key if isinstance(key, str) else "",
            value=fallback,
            variation=None,
            reason=EvalReason.error(MALFORMED_FLAG),
        )


def evaluate_all(flags: List[Mapping[str, Any]], ctx: Context) -> Dict[str, EvalResult]:
    """Evaluate every flag in a snapshot."""
    return {_key(f): evaluate(f, ctx) for f in flags}
