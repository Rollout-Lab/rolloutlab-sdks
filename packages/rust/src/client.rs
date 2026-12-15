use std::collections::{HashSet, VecDeque};
use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use arc_swap::{ArcSwap, ArcSwapOption};
use indexmap::IndexMap;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Map, Value};
use tokio::sync::watch;

use crate::evaluate::evaluate;
use crate::js;
use crate::transport::{Error, HttpRequest, Method, Transport};
use crate::types::{Context, ErrorKind, EvalResult, ReasonKind};

const USER_AGENT: &str = concat!("rolloutlab-rust/", env!("CARGO_PKG_VERSION"));
const BATCH: usize = 1000;
const MAX_QUEUE: usize = 5000;
const MAX_SEEN: usize = 50_000;

/// How the client evaluates flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Download the ruleset and evaluate in-process. Needs a server key (`rl_srv_…`). Reads are a few
    /// microseconds and keep working if the API is unreachable.
    Local,
    /// Ask the API to evaluate for the default context. Rules never leave the server.
    Remote,
}

/// The optional context argument of flag reads: pass `&ctx`, `Some(&ctx)` or `None` (the default
/// context set with [`ClientBuilder::context`] or [`Client::identify`]).
pub trait ContextArg<'a> {
    fn into_context(self) -> Option<&'a Context>;
}

impl<'a> ContextArg<'a> for &'a Context {
    fn into_context(self) -> Option<&'a Context> {
        Some(self)
    }
}

impl<'a> ContextArg<'a> for Option<&'a Context> {
    fn into_context(self) -> Option<&'a Context> {
        self
    }
}

type Listener = Arc<dyn Fn(&[String]) + Send + Sync>;
type ErrorHandler = Arc<dyn Fn(&Error) + Send + Sync>;

/// Configures a [`Client`]. Start with [`Client::builder`].
pub struct ClientBuilder {
    sdk_key: String,
    base_url: String,
    mode: Option<Mode>,
    context: Option<Context>,
    poll_interval: Duration,
    flush_interval: Duration,
    bootstrap: Map<String, Value>,
    expose_all: bool,
    on_error: Option<ErrorHandler>,
    transport: Option<Arc<dyn Transport>>,
}

impl fmt::Debug for ClientBuilder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClientBuilder")
            .field("base_url", &self.base_url)
            .field("mode", &self.mode)
            .field("poll_interval", &self.poll_interval)
            .field("flush_interval", &self.flush_interval)
            .finish_non_exhaustive()
    }
}

impl ClientBuilder {
    /// API base URL. Default `https://api.rolloutlab.dev`.
    pub fn base_url(mut self, url: impl Into<String>) -> Self {
        self.base_url = url.into().trim_end_matches('/').to_owned();
        self
    }

    /// Defaults to [`Mode::Local`] for `rl_srv_` keys and [`Mode::Remote`] otherwise.
    pub fn mode(mut self, mode: Mode) -> Self {
        self.mode = Some(mode);
        self
    }

    /// The default context, used when a read passes `None`. Server apps usually pass one per call.
    pub fn context(mut self, context: Context) -> Self {
        self.context = Some(context);
        self
    }

    /// How often to refresh flags. Default 30 seconds. `Duration::ZERO` turns polling off.
    pub fn poll_interval(mut self, every: Duration) -> Self {
        self.poll_interval = every;
        self
    }

    /// How often to send exposure and track events. Default 5 seconds. `Duration::ZERO` turns the
    /// timer off (call [`Client::flush`] yourself).
    pub fn flush_interval(mut self, every: Duration) -> Self {
        self.flush_interval = every;
        self
    }

    /// Values served before the first fetch completes, and for flags that error.
    pub fn bootstrap(mut self, values: Map<String, Value>) -> Self {
        self.bootstrap = values;
        self
    }

    /// Send an exposure for every evaluation, not only rollouts and experiments.
    pub fn expose_all(mut self, on: bool) -> Self {
        self.expose_all = on;
        self
    }

    /// Called with errors from background polling and flushing. Flag reads never fail.
    pub fn on_error(mut self, f: impl Fn(&Error) + Send + Sync + 'static) -> Self {
        self.on_error = Some(Arc::new(f));
        self
    }

    /// Replaces the HTTP transport, e.g. with a fake API in tests. See [`crate::transport_fn`].
    pub fn transport(mut self, t: impl Transport) -> Self {
        self.transport = Some(Arc::new(t));
        self
    }

    /// Creates the client and starts the first fetch in the background. Await [`Client::ready`]
    /// before reading flags if you need live values.
    ///
    /// Must be called inside a Tokio runtime ([`Error::NoRuntime`] otherwise).
    pub fn build(self) -> Result<Client, Error> {
        let runtime = tokio::runtime::Handle::try_current().map_err(|_| Error::NoRuntime)?;
        let transport = match self.transport {
            Some(t) => t,
            #[cfg(feature = "reqwest")]
            None => Arc::new(crate::transport::ReqwestTransport::new()),
            #[cfg(not(feature = "reqwest"))]
            None => return Err(Error::NoTransport),
        };
        let mode = self.mode.unwrap_or(if self.sdk_key.starts_with("rl_srv_") {
            Mode::Local
        } else {
            Mode::Remote
        });
        let (ready_tx, ready_rx) = watch::channel(false);
        let (shutdown, _) = watch::channel(());
        let inner = Arc::new(Inner {
            sdk_key: self.sdk_key,
            base_url: self.base_url,
            mode,
            bootstrap: self.bootstrap,
            expose_all: self.expose_all,
            on_error: self.on_error,
            transport,
            context: ArcSwapOption::from(self.context.map(Arc::new)),
            snapshot: ArcSwap::from_pointee(Snapshot::default()),
            etag: Mutex::new(None),
            refresh_lock: tokio::sync::Mutex::new(()),
            events: Mutex::new(Events::default()),
            listeners: Mutex::new(Vec::new()),
            next_listener: AtomicU64::new(1),
            ready: ready_rx,
            closed: AtomicBool::new(false),
            shutdown,
        });

        let first = Arc::clone(&inner);
        runtime.spawn(async move {
            if let Err(e) = first.refresh().await {
                first.report(&e);
            }
            let _ = ready_tx.send(true);
        });
        if !self.poll_interval.is_zero() {
            spawn_timer(&runtime, &inner, self.poll_interval, |c| {
                Box::pin(async move { c.refresh().await })
            });
        }
        if !self.flush_interval.is_zero() {
            spawn_timer(&runtime, &inner, self.flush_interval, |c| {
                Box::pin(async move { c.flush().await })
            });
        }
        Ok(Client { inner })
    }
}

type Job = fn(Arc<Inner>) -> crate::transport::BoxFuture<'static, Result<(), Error>>;

/// Runs `job` every `every` until the client is closed or the last handle is dropped. The task holds
/// only a weak reference, so it never keeps the client alive.
fn spawn_timer(runtime: &tokio::runtime::Handle, inner: &Arc<Inner>, every: Duration, job: Job) {
    let weak: Weak<Inner> = Arc::downgrade(inner);
    let mut stop = inner.shutdown.subscribe();
    runtime.spawn(async move {
        let mut ticks = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = ticks.tick() => {
                    let Some(inner) = weak.upgrade() else { break };
                    if inner.closed.load(Ordering::SeqCst) { break }
                    if let Err(e) = job(Arc::clone(&inner)).await {
                        inner.report(&e);
                    }
                }
                // fires on close(), and errors when the client is dropped
                _ = stop.changed() => break,
            }
        }
    });
}

#[derive(Default)]
struct Snapshot {
    /// Local mode: the ruleset, keyed by flag key, in API order.
    flags: IndexMap<String, Value>,
    /// Remote mode: results for the default context.
    remote: IndexMap<String, EvalResult>,
}

#[derive(Default)]
struct Events {
    queue: VecDeque<Value>,
    seen: HashSet<String>,
    /// (flag, variation) → reads since the last flush
    served: IndexMap<(String, String), u64>,
}

struct Inner {
    sdk_key: String,
    base_url: String,
    mode: Mode,
    bootstrap: Map<String, Value>,
    expose_all: bool,
    on_error: Option<ErrorHandler>,
    transport: Arc<dyn Transport>,
    context: ArcSwapOption<Context>,
    snapshot: ArcSwap<Snapshot>,
    etag: Mutex<Option<String>>,
    refresh_lock: tokio::sync::Mutex<()>,
    events: Mutex<Events>,
    listeners: Mutex<Vec<(u64, Listener)>>,
    next_listener: AtomicU64,
    ready: watch::Receiver<bool>,
    closed: AtomicBool,
    /// Dropped with the client, which stops the timers.
    shutdown: watch::Sender<()>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn decode(body: &[u8]) -> Result<Value, Error> {
    serde_json::from_slice(body).map_err(|e| Error::Decode(e.to_string()))
}

impl Inner {
    fn report(&self, e: &Error) {
        if let Some(f) = &self.on_error {
            f(e);
        }
    }

    fn request(&self, method: Method, path: &str, body: Option<Value>) -> HttpRequest {
        HttpRequest {
            method,
            url: format!("{}{}", self.base_url, path),
            headers: vec![
                ("x-rolloutlab-key".into(), self.sdk_key.clone()),
                ("content-type".into(), "application/json".into()),
                ("user-agent".into(), USER_AGENT.into()),
            ],
            body: body.map(|b| b.to_string().into_bytes()),
        }
    }

    async fn refresh(&self) -> Result<(), Error> {
        if self.closed.load(Ordering::SeqCst) {
            return Ok(());
        }
        let _guard = self.refresh_lock.lock().await;
        match self.mode {
            Mode::Local => {
                let mut req = self.request(Method::Get, "/sdk/v1/flags", None);
                if let Some(etag) = lock(&self.etag).clone() {
                    req.headers.push(("if-none-match".into(), etag));
                }
                let res = self.transport.send(req).await?;
                if res.status == 304 {
                    return Ok(());
                }
                if !(200..300).contains(&res.status) {
                    return Err(Error::Status {
                        request: "GET /sdk/v1/flags",
                        status: res.status,
                    });
                }
                let body = decode(&res.body)?;
                let flags = body
                    .get("flags")
                    .and_then(Value::as_array)
                    .ok_or_else(|| Error::Decode("missing `flags` array".into()))?;
                *lock(&self.etag) = res.header("etag").map(str::to_owned);
                self.apply_ruleset(flags);
            }
            Mode::Remote => {
                let Some(ctx) = self.context.load_full() else {
                    return Ok(());
                };
                let req = self.request(
                    Method::Post,
                    "/sdk/v1/evaluate",
                    Some(json!({ "context": &*ctx })),
                );
                let res = self.transport.send(req).await?;
                if !(200..300).contains(&res.status) {
                    return Err(Error::Status {
                        request: "POST /sdk/v1/evaluate",
                        status: res.status,
                    });
                }
                let body = decode(&res.body)?;
                let results = body
                    .get("results")
                    .and_then(Value::as_object)
                    .ok_or_else(|| Error::Decode("missing `results` object".into()))?;
                self.apply_remote(results);
            }
        }
        Ok(())
    }

    fn apply_ruleset(&self, flags: &[Value]) {
        let version = |f: Option<&Value>| {
            f.and_then(|f| f.get("config"))
                .and_then(|c| c.get("version"))
                .and_then(Value::as_f64)
        };
        let old = self.snapshot.load();
        let mut next = IndexMap::new();
        let mut changed = vec![];
        for f in flags {
            let Some(key) = f.get("key").and_then(Value::as_str) else {
                continue;
            };
            let prev = old.flags.get(key);
            if prev.is_none() || version(prev) != version(Some(f)) {
                changed.push(key.to_owned());
            }
            next.insert(key.to_owned(), f.clone());
        }
        self.snapshot.store(Arc::new(Snapshot {
            flags: next,
            remote: IndexMap::new(),
        }));
        self.emit(&changed);
    }

    fn apply_remote(&self, raw: &Map<String, Value>) {
        let old = self.snapshot.load();
        let mut next = IndexMap::new();
        let mut changed = vec![];
        for (k, v) in raw {
            if !v.is_object() {
                continue;
            }
            let r = EvalResult::from_json(k, v);
            if old.remote.get(k).map_or(true, |o| o.value != r.value) {
                changed.push(k.clone());
            }
            next.insert(k.clone(), r);
        }
        self.snapshot.store(Arc::new(Snapshot {
            flags: IndexMap::new(),
            remote: next,
        }));
        self.emit(&changed);
    }

    fn emit(&self, keys: &[String]) {
        if keys.is_empty() {
            return;
        }
        let listeners: Vec<Listener> = lock(&self.listeners)
            .iter()
            .map(|(_, l)| Arc::clone(l))
            .collect();
        for l in listeners {
            l(keys);
        }
    }

    fn record_exposure(&self, flag_key: &str, r: &EvalResult, context_key: String) {
        let variation = r.variation.clone().unwrap_or_default();
        let mut ev = lock(&self.events);
        *ev.served
            .entry((flag_key.to_owned(), variation.clone()))
            .or_insert(0) += 1;
        let id = format!("{flag_key}\0{variation}\0{context_key}");
        if ev.seen.contains(&id) {
            return;
        }
        ev.seen.insert(id);
        if ev.seen.len() > MAX_SEEN {
            ev.seen.clear();
        }
        let exposure = self.expose_all || r.reason.in_rollout == Some(true);
        ev.queue.push_back(json!({
            "type": if exposure { "exposure" } else { "evaluation" },
            "flagKey": flag_key,
            "variation": variation,
            "contextKey": context_key,
            "ts": now_ms(),
        }));
    }

    async fn flush(&self) -> Result<(), Error> {
        {
            let mut ev = lock(&self.events);
            if !ev.served.is_empty() {
                let ctx = self
                    .context
                    .load()
                    .as_ref()
                    .map_or_else(|| "sdk".to_owned(), |c| c.key());
                let ts = now_ms();
                let served = std::mem::take(&mut ev.served);
                for ((flag, variation), n) in served {
                    ev.queue.push_back(json!({
                        "type": "summary",
                        "flagKey": flag,
                        "variation": variation,
                        "value": n,
                        "contextKey": ctx,
                        "ts": ts,
                    }));
                }
            }
        }
        loop {
            let batch: Vec<Value> = {
                let mut ev = lock(&self.events);
                if ev.queue.is_empty() {
                    return Ok(());
                }
                let n = ev.queue.len().min(BATCH);
                ev.queue.drain(..n).collect()
            };
            let req = self.request(
                Method::Post,
                "/sdk/v1/events",
                Some(json!({ "events": &batch })),
            );
            let sent = match self.transport.send(req).await {
                Ok(res) if (200..300).contains(&res.status) => Ok(()),
                Ok(res) => Err(Error::Status {
                    request: "POST /sdk/v1/events",
                    status: res.status,
                }),
                Err(e) => Err(e),
            };
            if let Err(e) = sent {
                // put events back (bounded) and surface the error
                let mut ev = lock(&self.events);
                let room = MAX_QUEUE.saturating_sub(ev.queue.len()).min(batch.len());
                for e in batch.into_iter().take(room).rev() {
                    ev.queue.push_front(e);
                }
                return Err(e);
            }
        }
    }
}

/// Feature flag client for Rust servers.
///
/// Create one when your app starts and share it: it's cheap to clone (`Arc` inside) and is
/// `Send + Sync`. Flag reads never fail or block; on any problem they return the fallback, and
/// [`detail`](Client::detail) tells you why.
///
/// ```no_run
/// use rolloutlab::{Client, Context};
///
/// # async fn run() -> Result<(), rolloutlab::Error> {
/// let flags = Client::builder(std::env::var("ROLLOUTLAB_SERVER_KEY").unwrap()).build()?;
/// flags.ready().await;
///
/// let user = Context::new("user-ben").with("plan", "pro");
/// if flags.is_enabled("checkout.one-page", &user) {
///     // new code path
/// }
/// let layout = flags.string("checkout.layout", "classic", &user);
///
/// flags.close().await; // sends queued events and stops polling
/// # Ok(()) }
/// ```
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("base_url", &self.inner.base_url)
            .field("mode", &self.inner.mode)
            .finish_non_exhaustive()
    }
}

impl Client {
    /// Starts configuring a client. `sdk_key` is a server key (`rl_srv_…`) for local evaluation, or a
    /// client key (`rl_cli_…`) for remote evaluation.
    pub fn builder(sdk_key: impl Into<String>) -> ClientBuilder {
        ClientBuilder {
            sdk_key: sdk_key.into(),
            base_url: "https://api.rolloutlab.dev".into(),
            mode: None,
            context: None,
            poll_interval: Duration::from_secs(30),
            flush_interval: Duration::from_secs(5),
            bootstrap: Map::new(),
            expose_all: false,
            on_error: None,
            transport: None,
        }
    }

    /// The evaluation mode in use.
    pub fn mode(&self) -> Mode {
        self.inner.mode
    }

    /// Completes after the first fetch, whether it succeeded or failed.
    pub async fn ready(&self) {
        let mut rx = self.inner.ready.clone();
        let _ = rx.wait_for(|ready| *ready).await;
    }

    /// Re-fetches flags now. Listeners get the keys whose values changed.
    pub async fn refresh(&self) -> Result<(), Error> {
        self.inner.refresh().await
    }

    /// The default context, if one is set.
    pub fn context(&self) -> Option<Context> {
        self.inner.context.load().as_deref().cloned()
    }

    /// Switches the default context, e.g. after sign-in. In remote mode this re-fetches.
    pub async fn identify(&self, context: Context) -> Result<(), Error> {
        self.inner.context.store(Some(Arc::new(context)));
        if self.inner.mode == Mode::Remote {
            self.inner.refresh().await?;
        }
        Ok(())
    }

    /// The full result for a flag: value, variation and reason. Useful for debugging and logs.
    ///
    /// Returns `fallback` with an [`ReasonKind::Error`] reason when the flag is missing, can't be
    /// evaluated, or serves a different type than `fallback` (unless `fallback` is `null`).
    pub fn detail<'a>(
        &self,
        key: &str,
        fallback: impl Into<Value>,
        context: impl ContextArg<'a>,
    ) -> EvalResult {
        let fallback = fallback.into();
        let default_ctx;
        let ctx = match context.into_context() {
            Some(c) => Some(c),
            None => {
                default_ctx = self.inner.context.load_full();
                default_ctx.as_deref()
            }
        };
        let snapshot = self.inner.snapshot.load();
        let mut r = match self.inner.mode {
            Mode::Local => match ctx {
                Some(ctx) => evaluate(snapshot.flags.get(key), ctx, fallback.clone()),
                None => EvalResult::error(key, fallback.clone(), ErrorKind::MalformedFlag),
            },
            Mode::Remote => snapshot.remote.get(key).cloned().unwrap_or_else(|| {
                EvalResult::error(key, fallback.clone(), ErrorKind::FlagNotFound)
            }),
        };
        if r.reason.kind == ReasonKind::Error {
            if let Some(v) = self.inner.bootstrap.get(key) {
                r.value = v.clone();
            }
        }
        if r.reason.kind != ReasonKind::Error
            && !fallback.is_null()
            && js::type_of(Some(&fallback)) != js::type_of(Some(&r.value))
        {
            r.value = fallback;
            r.reason = crate::types::Reason::error(ErrorKind::WrongType);
        }
        if let Some(ctx) = ctx {
            if r.variation.as_deref().is_some_and(|v| !v.is_empty()) {
                self.inner.record_exposure(key, &r, ctx.key());
            }
        }
        r.flag_key = key.to_owned();
        r
    }

    /// The flag's raw JSON value, or `fallback`.
    pub fn variation<'a>(
        &self,
        key: &str,
        fallback: impl Into<Value>,
        context: impl ContextArg<'a>,
    ) -> Value {
        self.detail(key, fallback, context).value
    }

    /// A boolean flag's value, or `fallback`.
    pub fn bool<'a>(&self, key: &str, fallback: bool, context: impl ContextArg<'a>) -> bool {
        self.detail(key, fallback, context)
            .value
            .as_bool()
            .unwrap_or(fallback)
    }

    /// True only if the flag exists and serves `true`.
    pub fn is_enabled<'a>(&self, key: &str, context: impl ContextArg<'a>) -> bool {
        self.bool(key, false, context)
    }

    /// A string flag's value, or `fallback`.
    pub fn string<'a>(&self, key: &str, fallback: &str, context: impl ContextArg<'a>) -> String {
        match self.detail(key, fallback, context).value {
            Value::String(s) => s,
            _ => fallback.to_owned(),
        }
    }

    /// A number flag's value, or `fallback`.
    pub fn number<'a>(&self, key: &str, fallback: f64, context: impl ContextArg<'a>) -> f64 {
        self.detail(key, fallback, context)
            .value
            .as_f64()
            .unwrap_or(fallback)
    }

    /// A JSON flag's value deserialized into `T`, or `fallback` if it's missing or doesn't fit `T`.
    ///
    /// ```no_run
    /// # use rolloutlab::{Client, Context};
    /// #[derive(serde::Serialize, serde::Deserialize)]
    /// struct Limits { max_items: u32 }
    ///
    /// # fn f(flags: &Client, user: &Context) {
    /// let limits: Limits = flags.json("cart.limits", Limits { max_items: 10 }, user);
    /// # }
    /// ```
    pub fn json<'a, T: Serialize + DeserializeOwned>(
        &self,
        key: &str,
        fallback: T,
        context: impl ContextArg<'a>,
    ) -> T {
        let fb = serde_json::to_value(&fallback).unwrap_or(Value::Null);
        let r = self.detail(key, fb, context);
        if r.reason.kind == ReasonKind::Error && !self.inner.bootstrap.contains_key(key) {
            return fallback;
        }
        serde_json::from_value(r.value).unwrap_or(fallback)
    }

    /// Every flag's value for `context` (local mode) or the default context (remote mode).
    pub fn all<'a>(&self, context: impl ContextArg<'a>) -> Map<String, Value> {
        let snapshot = self.inner.snapshot.load();
        if self.inner.mode == Mode::Remote {
            return snapshot
                .remote
                .iter()
                .map(|(k, r)| (k.clone(), r.value.clone()))
                .collect();
        }
        let default_ctx;
        let ctx = match context.into_context() {
            Some(c) => c,
            None => {
                default_ctx = self.inner.context.load_full();
                match default_ctx.as_deref() {
                    Some(c) => c,
                    None => return Map::new(),
                }
            }
        };
        snapshot
            .flags
            .iter()
            .map(|(k, f)| (k.clone(), evaluate(Some(f), ctx, Value::Null).value))
            .collect()
    }

    /// Records a conversion or metric event for experiments, e.g. `track("checkout.completed", Some(49.0), &user)`.
    pub fn track<'a>(&self, metric: &str, value: Option<f64>, context: impl ContextArg<'a>) {
        let default_ctx;
        let ctx = match context.into_context() {
            Some(c) => c,
            None => {
                default_ctx = self.inner.context.load_full();
                match default_ctx.as_deref() {
                    Some(c) => c,
                    None => return,
                }
            }
        };
        let mut event =
            json!({ "type": "track", "metric": metric, "contextKey": ctx.key(), "ts": now_ms() });
        if let Some(v) = value {
            event["value"] = json!(v);
        }
        lock(&self.inner.events).queue.push_back(event);
    }

    /// Calls `listener` with the keys whose values changed after each fetch.
    pub fn on_change(&self, listener: impl Fn(&[String]) + Send + Sync + 'static) -> Subscription {
        let id = self.inner.next_listener.fetch_add(1, Ordering::Relaxed);
        lock(&self.inner.listeners).push((id, Arc::new(listener)));
        Subscription {
            id,
            inner: Arc::downgrade(&self.inner),
        }
    }

    /// Sends queued events now. Call before the process exits (or use [`close`](Client::close)).
    pub async fn flush(&self) -> Result<(), Error> {
        self.inner.flush().await
    }

    /// Stops polling and sends queued events. Flag reads keep serving the last values.
    ///
    /// Dropping every clone of the client also stops polling, but only `close` flushes events.
    pub async fn close(&self) {
        if self.inner.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        self.inner.shutdown.send_replace(());
        if let Err(e) = self.inner.flush().await {
            self.inner.report(&e);
        }
    }
}

/// A change listener added with [`Client::on_change`]. Call [`unsubscribe`](Subscription::unsubscribe)
/// to remove it; dropping it leaves the listener in place.
#[derive(Debug)]
pub struct Subscription {
    id: u64,
    inner: Weak<Inner>,
}

impl Subscription {
    /// Removes the listener.
    pub fn unsubscribe(self) {
        if let Some(inner) = self.inner.upgrade() {
            lock(&inner.listeners).retain(|(id, _)| *id != self.id);
        }
    }
}
