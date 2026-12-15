package dev.rolloutlab;

import dev.rolloutlab.core.EvalReason;
import dev.rolloutlab.core.EvalResult;
import dev.rolloutlab.core.Evaluator;
import dev.rolloutlab.core.Js;
import dev.rolloutlab.core.Json;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import org.jspecify.annotations.Nullable;

/**
 * Feature flag client for Java and Kotlin servers.
 *
 * <p>Create one per process and reuse it; it's thread-safe. With a server key it downloads your environment's ruleset,
 * evaluates flags in-process in microseconds and polls for changes in the background. Flag reads never throw: on any
 * problem they return your fallback, and {@link #detail} tells you why.
 *
 * <pre>{@code
 * RolloutlabClient flags = new RolloutlabClient(System.getenv("ROLLOUTLAB_SERVER_KEY"));
 * flags.awaitReady(Duration.ofSeconds(2));
 *
 * EvalContext user = EvalContext.builder(userId).set("plan", "pro").build();
 * if (flags.isEnabled("checkout.one-page", user)) { ... }
 * }</pre>
 *
 * <p>Background work runs on one daemon thread, so the client never keeps the JVM alive. Call {@link #close()} on
 * shutdown to send queued events.
 */
public final class RolloutlabClient implements AutoCloseable {
  /** This SDK's version, sent in the {@code user-agent} header. */
  public static final String VERSION = "0.1.0";

  private static final int MAX_BATCH = 1000;
  private static final int MAX_QUEUE = 5000;
  private static final int MAX_SEEN = 50_000;

  private final String sdkKey;
  private final String baseUrl;
  private final Mode mode;
  private final Duration pollInterval;
  private final Duration flushInterval;
  private final Map<String, @Nullable Object> bootstrap;
  private final boolean exposeAll;
  private final @Nullable Consumer<Throwable> onError;
  private final Transport transport;

  private volatile @Nullable Map<String, ?> context;
  private volatile Map<String, Map<String, Object>> ruleset = Collections.emptyMap();
  private volatile Map<String, EvalResult<Object>> remote = Collections.emptyMap();
  private volatile @Nullable String etag;
  private volatile boolean closed;

  private final Object refreshLock = new Object();
  private final Object eventLock = new Object();
  private final Object flushLock = new Object();
  private final List<Map<String, Object>> queue = new ArrayList<>();
  private final Set<String> seen = new HashSet<>();
  private final Map<String, Long> served = new LinkedHashMap<>();
  private final List<Consumer<List<String>>> listeners = new CopyOnWriteArrayList<>();
  private final CompletableFuture<Void> ready = new CompletableFuture<>();
  private final ScheduledExecutorService scheduler;

  /** A client with default options. {@code rl_srv_} keys evaluate locally, others remotely. */
  public RolloutlabClient(String sdkKey) {
    this(builder(sdkKey));
  }

  private RolloutlabClient(Builder b) {
    this.sdkKey = b.sdkKey;
    this.baseUrl = b.baseUrl.replaceFirst("/+$", "");
    this.mode = b.mode != null ? b.mode : (b.sdkKey.startsWith("rl_srv_") ? Mode.LOCAL : Mode.REMOTE);
    this.pollInterval = b.pollInterval;
    this.flushInterval = b.flushInterval;
    this.bootstrap = Collections.unmodifiableMap(new LinkedHashMap<>(b.bootstrap));
    this.exposeAll = b.exposeAll;
    this.onError = b.onError;
    this.transport = b.transport != null ? b.transport : Transport.httpClient(b.requestTimeout);
    this.context = b.context;
    this.scheduler =
        Executors.newSingleThreadScheduledExecutor(
            r -> {
              Thread t = new Thread(r, "rolloutlab-sdk");
              t.setDaemon(true);
              return t;
            });
    scheduler.execute(
        () -> {
          try {
            refresh();
          } catch (RuntimeException e) {
            report(e);
          } finally {
            ready.complete(null);
          }
        });
    if (!pollInterval.isZero() && !pollInterval.isNegative()) {
      long ms = pollInterval.toMillis();
      scheduler.scheduleWithFixedDelay(() -> guard(this::refresh), ms, ms, TimeUnit.MILLISECONDS);
    }
    if (!flushInterval.isZero() && !flushInterval.isNegative()) {
      long ms = flushInterval.toMillis();
      scheduler.scheduleWithFixedDelay(() -> guard(this::flush), ms, ms, TimeUnit.MILLISECONDS);
    }
  }

  /** Starts building a client. */
  public static Builder builder(String sdkKey) {
    return new Builder(sdkKey);
  }

  private void guard(Runnable r) {
    try {
      r.run();
    } catch (RuntimeException e) {
      report(e);
    }
  }

  private void report(Throwable e) {
    Consumer<Throwable> h = onError;
    if (h == null) return;
    try {
      h.accept(e);
    } catch (RuntimeException ignored) {
      // an error handler must not break the SDK
    }
  }

  /** The evaluation mode in use. */
  public Mode getMode() {
    return mode;
  }

  /** The default context set with the builder or {@link #identify}. */
  public @Nullable Map<String, ?> getContext() {
    return context;
  }

  /** Completes after the first fetch, whether it worked or not. Never completes exceptionally. */
  public CompletableFuture<Void> ready() {
    return ready;
  }

  /**
   * Waits up to {@code timeout} for the first fetch. Returns true if it finished (worked or failed), false on timeout.
   * Until then, reads return your fallback or a bootstrap value. Never throws.
   */
  public boolean awaitReady(Duration timeout) {
    try {
      ready.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
      return true;
    } catch (TimeoutException | ExecutionException e) {
      return false;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  private Map<String, String> headers() {
    Map<String, String> h = new LinkedHashMap<>();
    h.put("x-rolloutlab-key", sdkKey);
    h.put("content-type", "application/json");
    h.put("user-agent", "rolloutlab-java/" + VERSION);
    return h;
  }

  private Transport.Response send(String method, String path, @Nullable String body, Map<String, String> headers) {
    try {
      return transport.send(new Transport.Request(method, baseUrl + path, headers, body));
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new RolloutlabException(method + " " + path + " was interrupted", e);
    } catch (Exception e) {
      throw new RolloutlabException(method + " " + path + " failed: " + e, e);
    }
  }

  /**
   * Re-fetches flags now and notifies change listeners. Throws {@link RolloutlabException} on network errors (the
   * polling thread reports them to the error handler instead).
   */
  @SuppressWarnings("unchecked")
  public void refresh() {
    if (closed) return;
    synchronized (refreshLock) {
      if (mode == Mode.LOCAL) {
        Map<String, String> h = headers();
        String tag = etag;
        if (tag != null) h.put("if-none-match", tag);
        Transport.Response res = send("GET", "/sdk/v1/flags", null, h);
        if (res.getStatus() == 304) return;
        if (res.getStatus() < 200 || res.getStatus() > 299) {
          throw new RolloutlabException("GET /sdk/v1/flags failed (" + res.getStatus() + ")");
        }
        List<Object> flags;
        try {
          Object body = Json.parse(res.getBody());
          flags = (List<Object>) ((Map<String, Object>) body).get("flags");
          if (flags == null) throw new IllegalArgumentException("no flags in the response");
        } catch (RuntimeException e) {
          throw new RolloutlabException("GET /sdk/v1/flags returned an unexpected body", e);
        }
        Map<String, Map<String, Object>> next = new LinkedHashMap<>();
        for (Object f : flags) {
          if (f instanceof Map && ((Map<?, ?>) f).get("key") instanceof String) {
            Map<String, Object> flag = (Map<String, Object>) f;
            next.put((String) flag.get("key"), flag);
          }
        }
        Map<String, Map<String, Object>> prev = ruleset;
        List<String> changed = new ArrayList<>();
        for (Map.Entry<String, Map<String, Object>> e : next.entrySet()) {
          Map<String, Object> old = prev.get(e.getKey());
          if (old == null || !Objects.equals(version(old), version(e.getValue()))) changed.add(e.getKey());
        }
        etag = res.header("etag");
        ruleset = Collections.unmodifiableMap(next);
        emit(changed);
      } else {
        Map<String, ?> ctx = context;
        if (ctx == null) return;
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("context", ctx);
        Transport.Response res = send("POST", "/sdk/v1/evaluate", Json.stringify(payload), headers());
        if (res.getStatus() < 200 || res.getStatus() > 299) {
          throw new RolloutlabException("POST /sdk/v1/evaluate failed (" + res.getStatus() + ")");
        }
        Map<String, Object> raw;
        try {
          raw = (Map<String, Object>) ((Map<String, Object>) Json.parse(res.getBody())).get("results");
          if (raw == null) throw new IllegalArgumentException("no results in the response");
        } catch (RuntimeException e) {
          throw new RolloutlabException("POST /sdk/v1/evaluate returned an unexpected body", e);
        }
        Map<String, EvalResult<Object>> next = new LinkedHashMap<>();
        for (Map.Entry<String, Object> e : raw.entrySet()) {
          if (e.getValue() instanceof Map) next.put(e.getKey(), EvalResult.fromMap(e.getKey(), (Map<?, ?>) e.getValue()));
        }
        Map<String, EvalResult<Object>> prev = remote;
        List<String> changed = new ArrayList<>();
        for (Map.Entry<String, EvalResult<Object>> e : next.entrySet()) {
          EvalResult<Object> old = prev.get(e.getKey());
          if (old == null || !Json.stringify(old.getValue()).equals(Json.stringify(e.getValue().getValue()))) {
            changed.add(e.getKey());
          }
        }
        remote = Collections.unmodifiableMap(next);
        emit(changed);
      }
    }
  }

  private static @Nullable Object version(Map<String, Object> flag) {
    Object c = flag.get("config");
    if (!(c instanceof Map)) return null;
    Object v = ((Map<?, ?>) c).get("version");
    return v instanceof Number ? ((Number) v).doubleValue() : v;
  }

  private void emit(List<String> keys) {
    if (keys.isEmpty()) return;
    List<String> k = Collections.unmodifiableList(keys);
    for (Consumer<List<String>> l : listeners) {
      try {
        l.accept(k);
      } catch (RuntimeException e) {
        report(e);
      }
    }
  }

  /**
   * Calls {@code listener} with the keys whose values may have changed after each fetch. Runs on the SDK's background
   * thread. Returns a {@link Runnable} that removes the listener.
   */
  public Runnable onChange(Consumer<List<String>> listener) {
    listeners.add(Objects.requireNonNull(listener));
    return () -> listeners.remove(listener);
  }

  /**
   * Switches the default context. In remote mode this re-fetches values for the new context before returning; errors
   * go to the error handler.
   */
  public void identify(Map<String, ?> context) {
    this.context = context;
    if (mode == Mode.REMOTE) {
      try {
        refresh();
      } catch (RuntimeException e) {
        report(e);
      }
    }
  }

  // ---- reads ---------------------------------------------------------------------------------------------------

  /** Full evaluation result for the default context: value, variation and reason. */
  public EvalResult<Object> detail(String key, @Nullable Object fallback) {
    return detail(key, fallback, null);
  }

  /**
   * Full evaluation result with the variation and reason. Useful for debugging and for agents.
   *
   * @param context the context to evaluate for, or null for the default context
   */
  public EvalResult<Object> detail(String key, @Nullable Object fallback, @Nullable Map<String, ?> context) {
    Map<String, ?> ctx = context != null ? context : this.context;
    EvalResult<Object> r;
    if (mode == Mode.LOCAL) {
      if (ctx == null) {
        return new EvalResult<>(key, fallback, null, EvalReason.error(EvalReason.ErrorKind.MALFORMED_FLAG), null);
      }
      r = Evaluator.evaluate(ruleset.get(key), ctx, fallback);
    } else {
      EvalResult<Object> got = remote.get(key);
      r = got != null ? got : new EvalResult<>(key, fallback, null, EvalReason.error(EvalReason.ErrorKind.FLAG_NOT_FOUND), null);
    }
    if (r.getReason().getKind() == EvalReason.Kind.ERROR && bootstrap.containsKey(key)) {
      r = r.withValue(bootstrap.get(key));
    }
    if (r.getReason().getKind() != EvalReason.Kind.ERROR
        && fallback != null
        && !Js.typeOf(fallback).equals(Js.typeOf(r.getValue()))) {
      r = r.withValue(fallback, EvalReason.error(EvalReason.ErrorKind.WRONG_TYPE));
    }
    String variation = r.getVariation();
    if (ctx != null && variation != null && !variation.isEmpty()) {
      recordExposure(key, r, Js.string(ctx.containsKey("key") ? ctx.get("key") : Js.UNDEFINED));
    }
    return r.withFlagKey(key);
  }

  /** The flag's value for the default context, or {@code fallback}. */
  public @Nullable Object variation(String key, @Nullable Object fallback) {
    return detail(key, fallback, null).getValue();
  }

  /** The flag's value, or {@code fallback} if it's missing, not loaded or a different type. */
  public @Nullable Object variation(String key, @Nullable Object fallback, @Nullable Map<String, ?> context) {
    return detail(key, fallback, context).getValue();
  }

  /** True only if the flag exists and serves {@code true} for the default context. */
  public boolean isEnabled(String key) {
    return boolVariation(key, false, null);
  }

  /** True only if the flag exists and serves {@code true}. */
  public boolean isEnabled(String key, @Nullable Map<String, ?> context) {
    return boolVariation(key, false, context);
  }

  public boolean boolVariation(String key, boolean fallback) {
    return boolVariation(key, fallback, null);
  }

  /** A boolean flag's value. */
  public boolean boolVariation(String key, boolean fallback, @Nullable Map<String, ?> context) {
    Object v = detail(key, fallback, context).getValue();
    return v instanceof Boolean ? (Boolean) v : fallback;
  }

  public String stringVariation(String key, String fallback) {
    return stringVariation(key, fallback, null);
  }

  /** A string flag's value. */
  public String stringVariation(String key, String fallback, @Nullable Map<String, ?> context) {
    Object v = detail(key, fallback, context).getValue();
    return v instanceof String ? (String) v : fallback;
  }

  public double numberVariation(String key, double fallback) {
    return numberVariation(key, fallback, null);
  }

  /** A number flag's value. */
  public double numberVariation(String key, double fallback, @Nullable Map<String, ?> context) {
    Object v = detail(key, fallback, context).getValue();
    return v instanceof Number ? ((Number) v).doubleValue() : fallback;
  }

  public long longVariation(String key, long fallback) {
    return longVariation(key, fallback, null);
  }

  /** A number flag's value, truncated to a whole number. */
  public long longVariation(String key, long fallback, @Nullable Map<String, ?> context) {
    Object v = detail(key, fallback, context).getValue();
    return v instanceof Number ? ((Number) v).longValue() : fallback;
  }

  public <T> T jsonVariation(String key, T fallback) {
    return jsonVariation(key, fallback, null);
  }

  /**
   * A JSON flag's value: a {@code Map<String, Object>} for objects or a {@code List<Object>} for arrays. Returns
   * {@code fallback} if the flag serves the other shape.
   */
  @SuppressWarnings("unchecked")
  public <T> T jsonVariation(String key, T fallback, @Nullable Map<String, ?> context) {
    Object v = detail(key, fallback, context).getValue();
    if (fallback instanceof Map) return v instanceof Map ? (T) v : fallback;
    if (fallback instanceof List) return v instanceof List ? (T) v : fallback;
    return v != null && (v instanceof Map || v instanceof List) ? (T) v : fallback;
  }

  /** Every flag's value for the default context. */
  public Map<String, @Nullable Object> all() {
    return all(null);
  }

  /** Every flag's value for {@code context} (local mode) or the default context (remote mode). Records no events. */
  public Map<String, @Nullable Object> all(@Nullable Map<String, ?> context) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    if (mode == Mode.REMOTE) {
      for (Map.Entry<String, EvalResult<Object>> e : remote.entrySet()) out.put(e.getKey(), e.getValue().getValue());
      return out;
    }
    Map<String, ?> ctx = context != null ? context : this.context;
    if (ctx == null) return out;
    for (Map.Entry<String, Map<String, Object>> e : ruleset.entrySet()) {
      out.put(e.getKey(), Evaluator.evaluate(e.getValue(), ctx, null).getValue());
    }
    return out;
  }

  // ---- events --------------------------------------------------------------------------------------------------

  /** Records a conversion or metric event for the default context. */
  public void track(String metric) {
    track(metric, null, null);
  }

  /** Records a conversion or metric event for experiments. {@code value} and {@code context} may be null. */
  public void track(String metric, @Nullable Number value, @Nullable Map<String, ?> context) {
    Map<String, ?> ctx = context != null ? context : this.context;
    if (ctx == null) return;
    Map<String, Object> e = new LinkedHashMap<>();
    e.put("type", "track");
    e.put("metric", metric);
    if (value != null) e.put("value", value);
    e.put("contextKey", Js.string(ctx.containsKey("key") ? ctx.get("key") : Js.UNDEFINED));
    e.put("ts", System.currentTimeMillis());
    synchronized (eventLock) {
      if (queue.size() < MAX_QUEUE) queue.add(e);
    }
  }

  private void recordExposure(String flagKey, EvalResult<Object> r, String contextKey) {
    String sk = flagKey + '\u0000' + r.getVariation();
    String id = sk + '\u0000' + contextKey;
    synchronized (eventLock) {
      served.merge(sk, 1L, Long::sum);
      if (!seen.add(id)) return;
      if (seen.size() > MAX_SEEN) seen.clear();
      boolean exposure = exposeAll || r.getReason().isInRollout();
      Map<String, Object> e = new LinkedHashMap<>();
      e.put("type", exposure ? "exposure" : "evaluation");
      e.put("flagKey", flagKey);
      e.put("variation", r.getVariation());
      e.put("contextKey", contextKey);
      e.put("ts", System.currentTimeMillis());
      if (queue.size() < MAX_QUEUE) queue.add(e);
    }
  }

  /** Sends queued events now. Throws {@link RolloutlabException} if the request fails (the events are kept). */
  public void flush() {
    synchronized (flushLock) {
      while (true) {
        List<Map<String, Object>> batch;
        synchronized (eventLock) {
          if (!served.isEmpty()) {
            Map<String, ?> ctx = context;
            String ck = ctx == null ? "sdk" : Js.string(ctx.containsKey("key") ? ctx.get("key") : Js.UNDEFINED);
            long now = System.currentTimeMillis();
            for (Map.Entry<String, Long> s : served.entrySet()) {
              int i = s.getKey().indexOf('\u0000');
              Map<String, Object> e = new LinkedHashMap<>();
              e.put("type", "summary");
              e.put("flagKey", s.getKey().substring(0, i));
              e.put("variation", s.getKey().substring(i + 1));
              e.put("value", s.getValue());
              e.put("contextKey", ck);
              e.put("ts", now);
              queue.add(e);
            }
            served.clear();
          }
          if (queue.isEmpty()) return;
          int n = Math.min(queue.size(), MAX_BATCH);
          batch = new ArrayList<>(queue.subList(0, n));
          queue.subList(0, n).clear();
        }
        Map<String, Object> payload = new HashMap<>();
        payload.put("events", batch);
        try {
          Transport.Response res = send("POST", "/sdk/v1/events", Json.stringify(payload), headers());
          if (res.getStatus() < 200 || res.getStatus() > 299) {
            throw new RolloutlabException("POST /sdk/v1/events failed (" + res.getStatus() + ")");
          }
        } catch (RuntimeException e) {
          // put events back (bounded) and surface the error
          synchronized (eventLock) {
            int room = Math.max(0, Math.min(batch.size(), MAX_QUEUE - queue.size()));
            queue.addAll(0, batch.subList(0, room));
          }
          throw e;
        }
      }
    }
  }

  /** Stops polling, sends queued events and stops the background thread. Safe to call more than once. */
  @Override
  public void close() {
    if (closed) return;
    closed = true;
    scheduler.shutdown();
    try {
      scheduler.awaitTermination(5, TimeUnit.SECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
    scheduler.shutdownNow();
    try {
      flush();
    } catch (RuntimeException e) {
      report(e);
    }
    ready.complete(null);
  }

  /** Options for {@link RolloutlabClient}. */
  public static final class Builder {
    private final String sdkKey;
    private String baseUrl = "https://api.rolloutlab.dev";
    private @Nullable Mode mode;
    private @Nullable Map<String, ?> context;
    private Duration pollInterval = Duration.ofSeconds(30);
    private Duration flushInterval = Duration.ofSeconds(5);
    private Duration requestTimeout = Duration.ofSeconds(10);
    private Map<String, @Nullable Object> bootstrap = Collections.emptyMap();
    private boolean exposeAll;
    private @Nullable Consumer<Throwable> onError;
    private @Nullable Transport transport;

    private Builder(String sdkKey) {
      this.sdkKey = Objects.requireNonNull(sdkKey, "sdkKey");
    }

    /** API base URL. Defaults to {@code https://api.rolloutlab.dev}. */
    public Builder baseUrl(String baseUrl) {
      this.baseUrl = Objects.requireNonNull(baseUrl);
      return this;
    }

    /** Overrides the mode, which defaults to LOCAL for {@code rl_srv_} keys and REMOTE otherwise. */
    public Builder mode(Mode mode) {
      this.mode = mode;
      return this;
    }

    /** The default context. Servers usually pass a context to each read instead. */
    public Builder context(Map<String, ?> context) {
      this.context = context;
      return this;
    }

    /** How often to re-fetch flags. Default 30 seconds. {@link Duration#ZERO} turns polling off. */
    public Builder pollInterval(Duration d) {
      this.pollInterval = Objects.requireNonNull(d);
      return this;
    }

    /** How often to send exposure and track events. Default 5 seconds. {@link Duration#ZERO} turns the timer off. */
    public Builder flushInterval(Duration d) {
      this.flushInterval = Objects.requireNonNull(d);
      return this;
    }

    /** Connect and request timeout for the default transport. Default 10 seconds. */
    public Builder requestTimeout(Duration d) {
      this.requestTimeout = Objects.requireNonNull(d);
      return this;
    }

    /** Values served before the first fetch completes, and for flags that error. */
    public Builder bootstrap(Map<String, ?> values) {
      this.bootstrap = new LinkedHashMap<>(values);
      return this;
    }

    /** Send an exposure for every evaluation, not only rollouts and experiments. Default false. */
    public Builder exposeAll(boolean exposeAll) {
      this.exposeAll = exposeAll;
      return this;
    }

    /** Called with network and parsing errors from the background thread. Flag reads never throw. */
    public Builder onError(Consumer<Throwable> onError) {
      this.onError = onError;
      return this;
    }

    /** Sends HTTP requests. Defaults to {@link Transport#httpClient(Duration)}. */
    public Builder transport(Transport transport) {
      this.transport = transport;
      return this;
    }

    /** Creates the client and starts the first fetch. */
    public RolloutlabClient build() {
      return new RolloutlabClient(this);
    }
  }
}
