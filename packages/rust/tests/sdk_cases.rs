//! Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts),
//! checked in at packages/dart/test/fixtures/sdk_cases.json and shared by every SDK.
use rolloutlab::{bucket, evaluate, hash32, Context};
use serde_json::Value;

fn cases() -> Value {
    let path = std::env::var("SDK_CASES").unwrap_or_else(|_| {
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../dart/test/fixtures/sdk_cases.json"
        )
        .into()
    });
    serde_json::from_str(
        &std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {path}: {e}")),
    )
    .unwrap()
}

/// JSON equality where 1 and 1.0 are the same number, as in JS.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn suite_version() {
    assert_eq!(cases()["version"], 1);
}

#[test]
fn hash32_matches_core() {
    let c = cases();
    let all = c["hash"].as_array().unwrap();
    assert!(!all.is_empty());
    for h in all {
        let input = h["input"].as_str().unwrap();
        assert_eq!(
            u64::from(hash32(input)),
            h["hash32"].as_u64().unwrap(),
            "hash32({input:?})"
        );
    }
}

#[test]
fn bucket_matches_core() {
    let c = cases();
    for b in c["bucket"].as_array().unwrap() {
        let (seed, value) = (b["seed"].as_str().unwrap(), b["value"].as_str().unwrap());
        assert_eq!(
            bucket(seed, value),
            b["bucket"].as_f64().unwrap(),
            "bucket({seed:?}, {value:?})"
        );
    }
}

#[test]
fn evaluations_match_core() {
    let c = cases();
    let all = c["evaluations"].as_array().unwrap();
    let mut failures = vec![];
    for e in all {
        let ctx = Context::try_from(e["context"].clone()).expect("context is an object");
        let flag = e.get("flag").filter(|f| !f.is_null());
        let r = evaluate(
            flag,
            &ctx,
            e.get("fallback").cloned().unwrap_or(Value::Null),
        );
        let got = serde_json::json!({
            "value": r.value,
            "variation": r.variation,
            "reason": serde_json::to_value(&r.reason).unwrap(),
        });
        if !same(&got, &e["expected"]) {
            failures.push(format!(
                "{}\n  expected {}\n  got      {}",
                e["name"], e["expected"], got
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} cases failed:\n{}",
        failures.len(),
        all.len(),
        failures.join("\n")
    );
}
