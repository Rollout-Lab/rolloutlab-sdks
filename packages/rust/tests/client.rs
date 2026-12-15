use std::sync::{Arc, Mutex};
use std::time::Duration;

use rolloutlab::{
    transport_fn, Client, Context, Error, ErrorKind, HttpRequest, HttpResponse, Mode, ReasonKind,
};
use serde_json::{json, Map, Value};

fn bool_flag(key: &str, enabled: bool, version: i64) -> Value {
    json!({
        "key": key, "kind": "boolean",
        "variations": [{ "key": "off", "value": false }, { "key": "on", "value": true }],
        "config": { "enabled": enabled, "offVariation": "off", "fallthrough": { "variation": "on" }, "version": version }
    })
}

fn string_flag(key: &str) -> Value {
    json!({
        "key": key, "kind": "string",
        "variations": [{ "key": "a", "value": "monthly" }, { "key": "b", "value": "annual" }],
        "config": { "enabled": true, "offVariation": "a", "fallthrough": { "variation": "b" }, "version": 1 }
    })
}

/// A fake API that records requests.
#[derive(Default)]
struct State {
    flags: Vec<Value>,
    results: Map<String, Value>,
    etag: String,
    status: u16,
    requests: Vec<HttpRequest>,
    events: Vec<Value>,
}

#[derive(Clone)]
struct FakeApi(Arc<Mutex<State>>);

impl FakeApi {
    fn new(flags: Vec<Value>) -> Self {
        FakeApi(Arc::new(Mutex::new(State {
            flags,
            etag: "\"v1\"".into(),
            status: 200,
            ..Default::default()
        })))
    }
    fn with<R>(&self, f: impl FnOnce(&mut State) -> R) -> R {
        f(&mut self.0.lock().unwrap())
    }
    fn client(&self, key: &str) -> rolloutlab::ClientBuilder {
        let api = self.clone();
        Client::builder(key)
            .base_url("https://api.test/")
            .poll_interval(Duration::ZERO)
            .flush_interval(Duration::ZERO)
            .transport(transport_fn(move |req: HttpRequest| {
                let api = api.clone();
                async move { Ok(api.handle(req)) }
            }))
    }
    fn handle(&self, req: HttpRequest) -> HttpResponse {
        let mut s = self.0.lock().unwrap();
        s.requests.push(req.clone());
        if s.status != 200 {
            return HttpResponse::new(s.status, r#"{"error":"nope"}"#);
        }
        match req.path() {
            "/sdk/v1/flags" => {
                if req.header("if-none-match") == Some(s.etag.as_str()) {
                    return HttpResponse::new(304, "");
                }
                HttpResponse::new(200, json!({ "flags": s.flags }).to_string())
                    .with_header("ETag", s.etag.clone())
            }
            "/sdk/v1/evaluate" => {
                HttpResponse::new(200, json!({ "results": s.results }).to_string())
            }
            "/sdk/v1/events" => {
                let body: Value = serde_json::from_slice(req.body.as_deref().unwrap()).unwrap();
                s.events
                    .extend(body["events"].as_array().unwrap().iter().cloned());
                HttpResponse::new(200, r#"{"ok":true}"#)
            }
            _ => HttpResponse::new(404, "not found"),
        }
    }
}

#[tokio::test]
async fn local_mode_for_server_keys_and_sends_the_key_header() {
    let api = FakeApi::new(vec![bool_flag("beta", true, 1)]);
    let c = api.client("rl_srv_test").build().unwrap();
    assert_eq!(c.mode(), Mode::Local);
    c.ready().await;
    let req = api.with(|s| s.requests[0].clone());
    assert_eq!(req.url, "https://api.test/sdk/v1/flags");
    assert_eq!(req.header("x-rolloutlab-key"), Some("rl_srv_test"));
    assert!(req
        .header("user-agent")
        .unwrap()
        .starts_with("rolloutlab-rust/"));
    assert!(c.is_enabled("beta", &Context::new("u1")));
    c.close().await;
}

#[tokio::test]
async fn typed_reads_fallbacks_and_reasons() {
    let api = FakeApi::new(vec![bool_flag("beta", true, 1), string_flag("pricing")]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    let ctx = Context::new("u1");
    assert_eq!(c.string("pricing", "x", &ctx), "annual");
    assert!(c.bool("missing", true, &ctx));
    let d = c.detail("missing", true, &ctx);
    assert_eq!(d.reason.error_kind, Some(ErrorKind::FlagNotFound));
    assert_eq!(d.flag_key, "missing");
    // a fallback of the wrong type returns the fallback with WRONG_TYPE
    let w = c.detail("pricing", 5, &ctx);
    assert_eq!(w.value, json!(5));
    assert_eq!(w.reason.error_kind, Some(ErrorKind::WrongType));
    assert_eq!(c.number("pricing", 5.0, &ctx), 5.0);
    assert_eq!(
        Value::Object(c.all(&ctx)),
        json!({ "beta": true, "pricing": "annual" })
    );
    c.close().await;
}

#[tokio::test]
async fn json_reads_deserialize_into_types() {
    #[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
    struct Limits {
        max: u32,
    }
    let flag = json!({
        "key": "limits", "kind": "json",
        "variations": [{ "key": "a", "value": { "max": 3 } }, { "key": "b", "value": { "max": 50 } }],
        "config": { "enabled": true, "offVariation": "a", "fallthrough": { "variation": "b" } }
    });
    let api = FakeApi::new(vec![flag]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    let ctx = Context::new("u1");
    assert_eq!(
        c.json("limits", Limits { max: 1 }, &ctx),
        Limits { max: 50 }
    );
    assert_eq!(c.json("nope", Limits { max: 1 }, &ctx), Limits { max: 1 });
    // a value that doesn't fit T falls back
    assert_eq!(c.json("limits", vec![1u8], &ctx), vec![1u8]);
}

#[tokio::test]
async fn default_context_and_none() {
    let api = FakeApi::new(vec![bool_flag("beta", true, 1)]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    // no context in local mode returns the fallback
    assert_eq!(c.detail("beta", false, None).reason.kind, ReasonKind::Error);
    assert!(!c.is_enabled("beta", None));
    assert!(c.all(None).is_empty());
    c.identify(Context::new("u9")).await.unwrap();
    assert!(c.is_enabled("beta", None));
    assert!(c.is_enabled("beta", Some(&Context::new("u1"))));
    assert_eq!(c.context().unwrap().key(), "u9");
}

#[tokio::test]
async fn sends_if_none_match_and_treats_304_as_no_change() {
    let api = FakeApi::new(vec![bool_flag("beta", true, 1)]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    c.refresh().await.unwrap();
    let last = api.with(|s| s.requests.last().unwrap().clone());
    assert_eq!(last.header("if-none-match"), Some("\"v1\""));
    assert!(c.is_enabled("beta", &Context::new("u")));
}

#[tokio::test]
async fn emits_changed_keys_when_versions_change() {
    let api = FakeApi::new(vec![bool_flag("a", true, 1), bool_flag("b", true, 1)]);
    let seen = Arc::new(Mutex::new(Vec::<Vec<String>>::new()));
    let c = api.client("rl_srv_test").build().unwrap();
    let s2 = seen.clone();
    let sub = c.on_change(move |keys| s2.lock().unwrap().push(keys.to_vec()));
    c.ready().await;
    api.with(|s| {
        s.flags = vec![bool_flag("a", true, 1), bool_flag("b", false, 2)];
        s.etag = "\"v2\"".into();
    });
    c.refresh().await.unwrap();
    // The first fetch may land before the listener is added; the second always reports only "b".
    assert_eq!(seen.lock().unwrap().last().unwrap(), &vec!["b".to_string()]);
    assert!(!c.is_enabled("b", &Context::new("u")));
    sub.unsubscribe();
    api.with(|s| {
        s.flags = vec![bool_flag("a", false, 3)];
        s.etag = "\"v3\"".into();
    });
    let before = seen.lock().unwrap().len();
    c.refresh().await.unwrap();
    assert_eq!(seen.lock().unwrap().len(), before);
}

#[tokio::test]
async fn bootstrap_until_first_fetch_and_errors_go_to_on_error() {
    let api = FakeApi::new(vec![]);
    api.with(|s| s.status = 500);
    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    let e2 = errors.clone();
    let mut boot = Map::new();
    boot.insert("beta".into(), json!(true));
    let c = api
        .client("rl_srv_test")
        .bootstrap(boot)
        .on_error(move |e: &Error| e2.lock().unwrap().push(e.to_string()))
        .build()
        .unwrap();
    c.ready().await;
    assert!(c.is_enabled("beta", &Context::new("u")));
    assert_eq!(
        errors.lock().unwrap().as_slice(),
        ["rolloutlab: GET /sdk/v1/flags failed (500)"]
    );
    assert!(c.refresh().await.is_err());
}

#[tokio::test]
async fn remote_mode_posts_the_context() {
    let api = FakeApi::new(vec![]);
    api.with(|s| {
        s.results.insert(
            "beta".into(),
            json!({ "flagKey": "beta", "value": true, "variation": "on", "reason": { "kind": "RULE_MATCH", "ruleId": "r1", "inRollout": false } }),
        );
    });
    let c = api
        .client("rl_cli_test")
        .context(Context::new("u1").with("plan", "pro"))
        .build()
        .unwrap();
    assert_eq!(c.mode(), Mode::Remote);
    c.ready().await;
    let req = api.with(|s| s.requests[0].clone());
    assert_eq!(req.path(), "/sdk/v1/evaluate");
    let body: Value = serde_json::from_slice(req.body.as_deref().unwrap()).unwrap();
    assert_eq!(body, json!({ "context": { "key": "u1", "plan": "pro" } }));
    let d = c.detail("beta", false, None);
    assert!(d.value.as_bool().unwrap());
    assert_eq!(d.reason.rule_id.as_deref(), Some("r1"));
    assert_eq!(
        c.detail("nope", false, None).reason.error_kind,
        Some(ErrorKind::FlagNotFound)
    );
    assert_eq!(Value::Object(c.all(None)), json!({ "beta": true }));
}

#[tokio::test]
async fn events_exposures_summaries_and_tracks() {
    let rollout = json!({
        "key": "exp", "kind": "boolean",
        "variations": [{ "key": "off", "value": false }, { "key": "on", "value": true }],
        "config": { "enabled": true, "offVariation": "off",
                    "fallthrough": { "rollout": [{ "variation": "on", "weight": 1 }, { "variation": "off", "weight": 1 }] } }
    });
    let api = FakeApi::new(vec![bool_flag("beta", true, 1), rollout]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    let u = Context::new("u1");
    c.is_enabled("beta", &u);
    c.is_enabled("beta", &u); // deduped exposure, counted twice in the summary
    c.is_enabled("exp", &u);
    c.track("checkout.completed", Some(49.0), &u);
    c.close().await;
    let events = api.with(|s| s.events.clone());
    let types: Vec<&str> = events.iter().map(|e| e["type"].as_str().unwrap()).collect();
    assert_eq!(
        types,
        ["evaluation", "exposure", "track", "summary", "summary"]
    );
    assert_eq!(events[2]["value"], json!(49.0));
    assert_eq!(events[2]["contextKey"], "u1");
    assert_eq!(events[3]["flagKey"], "beta");
    assert_eq!(events[3]["value"], 2);
    assert_eq!(events[3]["contextKey"], "sdk");
}

#[tokio::test]
async fn failed_flush_requeues_events() {
    let api = FakeApi::new(vec![]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    api.with(|s| s.status = 503);
    c.track("m", None, &Context::new("u"));
    assert!(c.flush().await.is_err());
    api.with(|s| s.status = 200);
    c.flush().await.unwrap();
    assert_eq!(api.with(|s| s.events.len()), 1);
}

#[tokio::test]
async fn batches_of_at_most_1000() {
    let api = FakeApi::new(vec![]);
    let c = api.client("rl_srv_test").build().unwrap();
    c.ready().await;
    for i in 0..2500 {
        c.track("m", Some(i as f64), &Context::new("u"));
    }
    c.flush().await.unwrap();
    let posts = api.with(|s| {
        s.requests
            .iter()
            .filter(|r| r.path() == "/sdk/v1/events")
            .count()
    });
    assert_eq!(posts, 3);
    assert_eq!(api.with(|s| s.events.len()), 2500);
}

#[tokio::test(start_paused = true)]
async fn polls_on_an_interval_and_stops_on_close_or_drop() {
    let api = FakeApi::new(vec![bool_flag("beta", true, 1)]);
    let c = api
        .client("rl_srv_test")
        .poll_interval(Duration::from_secs(30))
        .build()
        .unwrap();
    c.ready().await;
    let count = || api.with(|s| s.requests.len());
    assert_eq!(count(), 1);
    tokio::time::sleep(Duration::from_secs(61)).await;
    assert_eq!(count(), 3);
    c.close().await;
    tokio::time::sleep(Duration::from_secs(120)).await;
    assert_eq!(count(), 3);

    let c2 = api
        .client("rl_srv_test")
        .poll_interval(Duration::from_secs(30))
        .build()
        .unwrap();
    c2.ready().await;
    let before = count();
    drop(c2);
    tokio::time::sleep(Duration::from_secs(120)).await;
    assert_eq!(count(), before);
}

#[test]
fn build_outside_a_runtime_is_an_error() {
    let err = Client::builder("rl_srv_x").build().unwrap_err();
    assert!(matches!(err, Error::NoRuntime));
}

#[test]
fn client_is_send_sync_clone() {
    fn check<T: Send + Sync + Clone + 'static>() {}
    check::<Client>();
}
