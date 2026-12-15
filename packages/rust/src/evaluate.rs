//! Port of `packages/core/src/evaluate.ts`. Keep the two in step: the shared cases generated from core
//! (`packages/dart/test/fixtures/sdk_cases.json`) must keep passing.
//!
//! Flags are evaluated as decoded JSON (the `/sdk/v1/flags` payload) rather than typed models, so a
//! malformed config behaves exactly as it does in core instead of failing to parse.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use regex::Regex;
use serde_json::{Map, Value};

use crate::hash::bucket;
use crate::js;
use crate::types::{Context, ErrorKind, EvalResult, Reason, ReasonKind};

static NULL: Value = Value::Null;

/// The flag can't be evaluated; core throws (or finds no variation) and serves the fallback.
struct Malformed;
type R<T> = Result<T, Malformed>;

fn get<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|m| m.get(key))
}

/// `x ?? y`: absent and null both fall through.
fn present(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| !v.is_null())
}

fn list(v: Option<&Value>) -> R<&Vec<Value>> {
    v.and_then(Value::as_array).ok_or(Malformed)
}

fn object(v: Option<&Value>) -> R<&Map<String, Value>> {
    v.and_then(Value::as_object).ok_or(Malformed)
}

/// Looks up a context attribute: a literal key first, then a dotted path (`account.plan`, `tags.0`).
fn attr<'a>(ctx: &'a Map<String, Value>, path: &str) -> Option<Cow<'a, Value>> {
    if let Some(v) = ctx.get(path) {
        return Some(Cow::Borrowed(v));
    }
    let mut parts = path.split('.');
    let first = parts.next()?;
    let mut cur: Cow<'a, Value> = Cow::Borrowed(ctx.get(first)?);
    for part in parts {
        cur = match cur {
            Cow::Borrowed(Value::Object(m)) => Cow::Borrowed(m.get(part)?),
            Cow::Borrowed(Value::Array(a)) => {
                if part == "length" {
                    Cow::Owned(Value::from(a.len()))
                } else {
                    let i: usize = part
                        .parse()
                        .ok()
                        .filter(|i: &usize| i.to_string() == part)?;
                    Cow::Borrowed(a.get(i)?)
                }
            }
            _ => return None,
        };
    }
    Some(cur)
}

/// `/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/` on the trimmed string.
fn parse_semver(v: &Value) -> Option<[f64; 3]> {
    let s = js::js_trim(v.as_str()?);
    let s = s.strip_prefix('v').unwrap_or(s);
    let b = s.as_bytes();
    let digits = |from: usize| b[from..].iter().take_while(|c| c.is_ascii_digit()).count();
    let mut out = [0f64; 3];
    let n = digits(0);
    if n == 0 {
        return None;
    }
    out[0] = s[..n].parse().ok()?;
    let mut i = n;
    for slot in out.iter_mut().skip(1) {
        if i < b.len() && b[i] == b'.' {
            let n = digits(i + 1);
            if n == 0 {
                break;
            }
            *slot = s[i + 1..i + 1 + n].parse().ok()?;
            i += 1 + n;
        } else {
            break;
        }
    }
    Some(out)
}

fn cmp_semver(a: [f64; 3], b: [f64; 3]) -> f64 {
    for i in 0..3 {
        if a[i] != b[i] {
            return a[i] - b[i];
        }
    }
    0.0
}

/// Compiled patterns for `matches`, so a hot flag doesn't recompile its regex on every read.
fn regex(pattern: &str) -> Option<Regex> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<Regex>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = cache.get(pattern) {
        return r.clone();
    }
    if cache.len() >= 512 {
        cache.clear();
    }
    let r = Regex::new(pattern).ok();
    cache.insert(pattern.to_owned(), r.clone());
    r
}

fn loose_in(actual: &Value, expected: &Value) -> bool {
    js::strict_equals(Some(actual), Some(expected))
        || js::to_string(Some(actual)) == js::to_string(Some(expected))
}

fn match_one(op: &str, actual: &Value, expected: &Value) -> bool {
    match op {
        "in" => loose_in(actual, expected),
        "notIn" => !loose_in(actual, expected),
        "contains" => actual
            .as_str()
            .is_some_and(|a| a.contains(&js::to_string(Some(expected)))),
        "startsWith" => actual
            .as_str()
            .is_some_and(|a| a.starts_with(&js::to_string(Some(expected)))),
        "endsWith" => actual
            .as_str()
            .is_some_and(|a| a.ends_with(&js::to_string(Some(expected)))),
        // JS regex syntax mostly carries over; patterns this engine can't compile (lookaround,
        // backreferences) never match, like an invalid pattern in core.
        "matches" => actual
            .as_str()
            .is_some_and(|a| regex(&js::to_string(Some(expected))).is_some_and(|r| r.is_match(a))),
        "lt" => js::to_number(Some(actual)) < js::to_number(Some(expected)),
        "lte" => js::to_number(Some(actual)) <= js::to_number(Some(expected)),
        "gt" => js::to_number(Some(actual)) > js::to_number(Some(expected)),
        "gte" => js::to_number(Some(actual)) >= js::to_number(Some(expected)),
        "semverEq" | "semverLt" | "semverGt" => {
            match (parse_semver(actual), parse_semver(expected)) {
                (Some(a), Some(b)) => {
                    let c = cmp_semver(a, b);
                    match op {
                        "semverEq" => c == 0.0,
                        "semverLt" => c < 0.0,
                        _ => c > 0.0,
                    }
                }
                _ => false,
            }
        }
        _ => false,
    }
}

fn as_values(v: &Value) -> &[Value] {
    match v {
        Value::Array(a) => a,
        other => std::slice::from_ref(other),
    }
}

fn clause_matches(clause: &Value, ctx: &Map<String, Value>) -> R<bool> {
    let clause = clause.as_object().ok_or(Malformed)?;
    let op = clause.get("op").and_then(Value::as_str).unwrap_or("");
    let actual = attr(ctx, &js::to_string(clause.get("attribute")));
    let result = if op == "exists" {
        actual.as_deref().is_some_and(|v| !v.is_null())
    } else if let Some(actual) = actual.as_deref() {
        let expected = list(clause.get("values"))?;
        let values = as_values(actual);
        if op == "notIn" {
            values
                .iter()
                .all(|a| expected.iter().all(|v| match_one("notIn", a, v)))
        } else {
            // arrays in a context match if any element matches any value
            values
                .iter()
                .any(|a| expected.iter().any(|v| match_one(op, a, v)))
        }
    } else {
        op == "notIn"
    };
    Ok(if js::truthy(clause.get("negate")) {
        !result
    } else {
        result
    })
}

/// Picks the variation a `serve` gives this context. `None` means core's `null` variation.
fn resolve_serve<'a>(
    serve: Option<&'a Value>,
    flag: &'a Value,
    ctx: &Map<String, Value>,
) -> R<(&'a Value, bool)> {
    let serve = object(serve)?;
    if let Some(v) = serve.get("variation") {
        return Ok((v, false));
    }
    let rollout = list(serve.get("rollout"))?;
    let mut total = 0.0;
    for w in rollout {
        total += js::max0(
            Some(w)
                .filter(|w| w.is_object())
                .ok_or(Malformed)?
                .get("weight"),
        );
    }
    if total <= 0.0 {
        return Ok((&NULL, false));
    }
    let by = present(serve.get("bucketBy"))
        .map(|v| js::to_string(Some(v)))
        .unwrap_or_else(|| "key".into());
    let bucket_value = match attr(ctx, &by) {
        Some(v) if !v.is_null() => js::to_string(Some(&v)),
        _ => js::to_string(ctx.get("key")),
    };
    let seed = present(serve.get("seed"))
        .or_else(|| present(get(flag, "salt")))
        .or_else(|| present(get(flag, "key")));
    let b = bucket(&js::to_string(seed), &bucket_value) * total;
    let mut acc = 0.0;
    for w in rollout {
        acc += js::max0(w.get("weight"));
        if b < acc {
            return Ok((w.get("variation").unwrap_or(&NULL), true));
        }
    }
    let last = rollout.last().ok_or(Malformed)?;
    Ok((last.get("variation").unwrap_or(&NULL), true))
}

fn version(flag: &Value) -> Option<i64> {
    get(flag, "config")
        .and_then(|c| c.get("version"))
        .and_then(Value::as_f64)
        .map(|f| f as i64)
}

fn flag_key(flag: &Value) -> String {
    js::to_string(get(flag, "key"))
}

fn result(
    flag: &Value,
    variation_key: Option<&Value>,
    reason: Reason,
    fallback: Value,
) -> R<EvalResult> {
    for v in list(get(flag, "variations"))? {
        let vk = get(v, "key");
        if js::strict_equals(vk, variation_key) {
            return Ok(EvalResult {
                flag_key: flag_key(flag),
                // a variation with no `value` serves undefined in JS, which JSON turns into null
                value: get(v, "value").cloned().unwrap_or(Value::Null),
                variation: Some(match vk {
                    Some(Value::String(s)) => s.clone(),
                    other => js::to_string(other),
                }),
                reason,
                version: version(flag),
            });
        }
    }
    Ok(EvalResult {
        flag_key: flag_key(flag),
        value: fallback,
        variation: None,
        reason: Reason::error(ErrorKind::MalformedFlag),
        version: version(flag),
    })
}

/// JS `Object.entries` order: integer-like keys ascending first, then insertion order.
fn js_entries(m: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let index = |k: &str| {
        k.parse::<u32>()
            .ok()
            .filter(|i| *i < u32::MAX && i.to_string() == k)
    };
    let mut ints: Vec<_> = m.iter().filter(|(k, _)| index(k).is_some()).collect();
    ints.sort_by_key(|(k, _)| index(k));
    ints.extend(m.iter().filter(|(k, _)| index(k).is_none()));
    ints
}

fn rule_id(v: Option<&Value>) -> Option<String> {
    present(v).map(|v| js::to_string(Some(v)))
}

fn evaluate_inner(flag: &Value, ctx: &Map<String, Value>, fallback: Value) -> R<EvalResult> {
    let cfg = object(get(flag, "config"))?;
    if !js::truthy(cfg.get("enabled")) {
        return result(
            flag,
            cfg.get("offVariation"),
            Reason::new(ReasonKind::Off),
            fallback,
        );
    }

    if let Some(targets) = present(cfg.get("targets")) {
        let targets = targets.as_object().ok_or(Malformed)?;
        let key = ctx.get("key");
        for (variation, keys) in js_entries(targets) {
            if list(Some(keys))?
                .iter()
                .any(|k| js::strict_equals(Some(k), key))
            {
                let variation = Value::String(variation.clone());
                return result(
                    flag,
                    Some(&variation),
                    Reason::new(ReasonKind::TargetMatch),
                    fallback,
                );
            }
        }
    }

    if let Some(rules) = present(cfg.get("rules")) {
        for rule in list(Some(rules))? {
            let rule = rule.as_object().ok_or(Malformed)?;
            let mut all = true;
            for clause in list(rule.get("clauses"))? {
                if !clause_matches(clause, ctx)? {
                    all = false;
                    break;
                }
            }
            if all {
                let (variation, in_rollout) = resolve_serve(rule.get("serve"), flag, ctx)?;
                let reason = Reason {
                    kind: ReasonKind::RuleMatch,
                    rule_id: rule_id(rule.get("id")),
                    in_rollout: Some(in_rollout),
                    error_kind: None,
                };
                return result(flag, Some(variation), reason, fallback);
            }
        }
    }

    let (variation, in_rollout) = resolve_serve(cfg.get("fallthrough"), flag, ctx)?;
    let reason = Reason {
        in_rollout: Some(in_rollout),
        ..Reason::new(ReasonKind::Fallthrough)
    };
    result(flag, Some(variation), reason, fallback)
}

/// Evaluates one flag (one entry of the `/sdk/v1/flags` payload) for one context.
///
/// Pure and synchronous. Never panics or fails: a missing flag returns `fallback` with
/// [`ErrorKind::FlagNotFound`], and a flag that can't be evaluated returns `fallback` with
/// [`ErrorKind::MalformedFlag`].
///
/// ```
/// use rolloutlab::{evaluate, Context, ReasonKind};
/// use serde_json::json;
///
/// let flag = json!({
///     "key": "checkout.layout",
///     "variations": [{ "key": "classic", "value": "classic" }, { "key": "one-page", "value": "one-page" }],
///     "config": {
///         "enabled": true,
///         "offVariation": "classic",
///         "rules": [{ "id": "paid", "clauses": [{ "attribute": "plan", "op": "in", "values": ["pro"] }],
///                     "serve": { "variation": "one-page" } }],
///         "fallthrough": { "variation": "classic" }
///     }
/// });
/// let r = evaluate(Some(&flag), &Context::new("u1").with("plan", "pro"), json!("classic"));
/// assert_eq!(r.value, json!("one-page"));
/// assert_eq!(r.reason.kind, ReasonKind::RuleMatch);
/// ```
pub fn evaluate(flag: Option<&Value>, ctx: &Context, fallback: Value) -> EvalResult {
    let flag = match flag {
        Some(f) if js::truthy(Some(f)) => f,
        _ => return EvalResult::error("", fallback, ErrorKind::FlagNotFound),
    };
    match evaluate_inner(flag, ctx.as_map(), fallback.clone()) {
        Ok(r) => r,
        Err(Malformed) => EvalResult::error(
            get(flag, "key").and_then(Value::as_str).unwrap_or(""),
            fallback,
            ErrorKind::MalformedFlag,
        ),
    }
}

/// Evaluates every flag in a `/sdk/v1/flags` payload's `flags` array, keyed by flag key.
pub fn evaluate_all<'a>(
    flags: impl IntoIterator<Item = &'a Value>,
    ctx: &Context,
) -> indexmap::IndexMap<String, EvalResult> {
    flags
        .into_iter()
        .map(|f| (flag_key(f), evaluate(Some(f), ctx, Value::Null)))
        .collect()
}
