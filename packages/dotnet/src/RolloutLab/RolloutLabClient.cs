using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using RolloutLab.Internal;

namespace RolloutLab
{
    /// <summary>
    /// Feature flag client for .NET servers and apps. A port of <c>@rolloutlab/js</c>.
    /// </summary>
    /// <remarks>
    /// Create one per process and reuse it; it is safe to use from many threads. Flag reads never throw: on any
    /// problem they return the fallback, and <see cref="Detail{T}"/> tells you why. Dispose it (or call
    /// <see cref="CloseAsync"/>) on shutdown so queued events are sent.
    /// <code>
    /// await using var flags = new RolloutLabClient(Environment.GetEnvironmentVariable("ROLLOUTLAB_SERVER_KEY")!);
    /// await flags.ReadyAsync();
    /// var user = new EvalContext("user-42") { ["plan"] = "pro" };
    /// if (flags.IsEnabled("checkout.one-page", user)) { /* new path */ }
    /// </code>
    /// </remarks>
    public sealed class RolloutLabClient : IRolloutLabClient
    {
        /// <summary>The SDK version, sent in the User-Agent header.</summary>
        public const string SdkVersion = "0.1.0";

        private static readonly JsonElement EmptyObject = Evaluator.Parse("{}");

        private readonly RolloutLabOptions _options;
        private readonly HttpClient _http;
        private readonly bool _ownsHttp;
        private readonly Dictionary<string, JsonElement> _bootstrap = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        private readonly CancellationTokenSource _closing = new CancellationTokenSource();
        private readonly Task _ready;
        private readonly List<Task> _loops = new List<Task>();
        private readonly object _eventsLock = new object();
        private readonly List<QueuedEvent> _queue = new List<QueuedEvent>();
        private readonly HashSet<string> _seen = new HashSet<string>(StringComparer.Ordinal);
        private readonly Dictionary<string, int> _served = new Dictionary<string, int>(StringComparer.Ordinal);
        private readonly SemaphoreSlim _flushing = new SemaphoreSlim(1, 1);
        private volatile EvalContext? _context;
        private volatile Dictionary<string, JsonElement> _ruleset = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        private volatile Dictionary<string, EvalResult> _remote = new Dictionary<string, EvalResult>(StringComparer.Ordinal);
        private string? _etag;
        private volatile bool _initialized;
        private int _closed;

        /// <summary>Creates a client with just an SDK key and default settings, and starts the first fetch.</summary>
        public RolloutLabClient(string sdkKey) : this(new RolloutLabOptions { SdkKey = sdkKey })
        {
        }

        /// <summary>Creates a client and starts the first fetch. Await <see cref="ReadyAsync(CancellationToken)"/>
        /// before reading flags if you need live values.</summary>
        /// <param name="options">Settings. <see cref="RolloutLabOptions.SdkKey"/> is required.</param>
        /// <param name="httpClient">An HttpClient to use, for example from <c>IHttpClientFactory</c>. The client
        /// doesn't dispose an HttpClient you pass in.</param>
        public RolloutLabClient(RolloutLabOptions options, HttpClient? httpClient = null)
        {
            if (options is null) throw new ArgumentNullException(nameof(options));
            if (string.IsNullOrWhiteSpace(options.SdkKey)) throw new ArgumentException("SdkKey is required.", nameof(options));
            _options = options;
            Mode = options.Mode ?? (options.SdkKey.StartsWith("rl_srv_", StringComparison.Ordinal) ? EvaluationMode.Local : EvaluationMode.Remote);
            BaseUrl = (string.IsNullOrEmpty(options.BaseUrl) ? "https://api.rolloutlab.dev" : options.BaseUrl).TrimEnd('/');
            _context = options.Context;
            _http = httpClient ?? new HttpClient();
            _ownsHttp = httpClient is null;
            if (options.Bootstrap != null)
            {
                foreach (var kv in options.Bootstrap) _bootstrap[kv.Key] = ToElement(kv.Value);
            }

            _ready = StartAsync();
            if (options.PollInterval > TimeSpan.Zero) _loops.Add(LoopAsync(options.PollInterval, RefreshAsync));
            if (options.FlushInterval > TimeSpan.Zero) _loops.Add(LoopAsync(options.FlushInterval, FlushAsync));
        }

        /// <summary>Local (server key) or remote (client key) evaluation.</summary>
        public EvaluationMode Mode { get; }

        /// <summary>The API URL, without a trailing slash.</summary>
        public string BaseUrl { get; }

        /// <summary>The current default context, set with <see cref="RolloutLabOptions.Context"/> or
        /// <see cref="IdentifyAsync"/>.</summary>
        public EvalContext? Context => _context;

        /// <summary>True once flags have been fetched successfully at least once.</summary>
        public bool Initialized => _initialized;

        /// <summary>Raised after a fetch with the keys of the flags that changed. Handlers run on a background
        /// thread.</summary>
        public event EventHandler<FlagsChangedEventArgs>? FlagsChanged;

        /// <summary>Calls <paramref name="listener"/> with the keys of the flags that change. Dispose the result to
        /// stop.</summary>
        public IDisposable OnChange(Action<IReadOnlyList<string>> listener)
        {
            EventHandler<FlagsChangedEventArgs> handler = (_, e) => listener(e.Keys);
            FlagsChanged += handler;
            return new Unsubscriber(() => FlagsChanged -= handler);
        }

        private async Task StartAsync()
        {
            await Task.Yield();
            try
            {
                await RefreshAsync().ConfigureAwait(false);
            }
            catch (Exception e)
            {
                ReportError(e);
            }
        }

        private async Task LoopAsync(TimeSpan interval, Func<Task> work)
        {
            var token = _closing.Token;
            while (!token.IsCancellationRequested)
            {
                try
                {
                    await Task.Delay(interval, token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                try
                {
                    await work().ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (token.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception e)
                {
                    ReportError(e);
                }
            }
        }

        private void ReportError(Exception e)
        {
            try
            {
                _options.OnError?.Invoke(e);
            }
            catch
            {
                // an error handler must never break polling
            }
        }

        /// <summary>Completes after the first fetch, whether it succeeded or failed. Never throws, except for
        /// <see cref="OperationCanceledException"/> when <paramref name="cancellationToken"/> is cancelled first.</summary>
        public async Task ReadyAsync(CancellationToken cancellationToken = default)
        {
            if (!cancellationToken.CanBeCanceled)
            {
                await _ready.ConfigureAwait(false);
                return;
            }
            var cancelled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using (cancellationToken.Register(() => cancelled.TrySetResult(true)))
            {
                await Task.WhenAny(_ready, cancelled.Task).ConfigureAwait(false);
            }
            cancellationToken.ThrowIfCancellationRequested();
        }

        /// <summary>Waits up to <paramref name="timeout"/> for the first fetch. Returns true if flags loaded in
        /// time; otherwise reads serve fallbacks (or bootstrap values) until they do.</summary>
        public async Task<bool> ReadyAsync(TimeSpan timeout)
        {
            await Task.WhenAny(_ready, Task.Delay(timeout)).ConfigureAwait(false);
            return _initialized;
        }

        private HttpRequestMessage Request(HttpMethod method, string path, string? body = null)
        {
            var req = new HttpRequestMessage(method, BaseUrl + path);
            req.Headers.TryAddWithoutValidation("x-rolloutlab-key", _options.SdkKey);
            req.Headers.TryAddWithoutValidation("User-Agent", "RolloutLab.NET/" + SdkVersion);
            if (body != null) req.Content = new StringContent(body, Encoding.UTF8, "application/json");
            return req;
        }

        private async Task<(HttpStatusCode Status, string Body, string? ETag)> SendAsync(HttpRequestMessage req)
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(_closing.Token);
            if (_options.RequestTimeout > TimeSpan.Zero) cts.CancelAfter(_options.RequestTimeout);
            using (req)
            using (var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false))
            {
                var body = res.Content == null ? "" : await res.Content.ReadAsStringAsync().ConfigureAwait(false);
                var etag = res.Headers.ETag?.ToString();
                if (etag is null && res.Headers.TryGetValues("etag", out var values)) etag = values.FirstOrDefault();
                return (res.StatusCode, body, etag);
            }
        }

        private static bool Ok(HttpStatusCode s) => (int)s >= 200 && (int)s <= 299;

        /// <summary>Re-fetches flags now and raises <see cref="FlagsChanged"/> for the keys that changed. Throws
        /// <see cref="RolloutLabException"/> on HTTP errors (the polling loop reports them to
        /// <see cref="RolloutLabOptions.OnError"/> instead).</summary>
        public async Task RefreshAsync()
        {
            if (Volatile.Read(ref _closed) != 0) return;
            if (Mode == EvaluationMode.Local)
            {
                var req = Request(HttpMethod.Get, "/sdk/v1/flags");
                var etag = Volatile.Read(ref _etag);
                if (etag != null) req.Headers.TryAddWithoutValidation("If-None-Match", etag);
                var (status, body, newEtag) = await SendAsync(req).ConfigureAwait(false);
                if (status == HttpStatusCode.NotModified)
                {
                    _initialized = true;
                    return;
                }
                if (!Ok(status)) throw new RolloutLabException($"GET /sdk/v1/flags failed ({(int)status})", (int)status);
                var root = ParseBody(body);
                if (!root.TryGetProperty("flags", out var flags) || flags.ValueKind != JsonValueKind.Array)
                    throw new RolloutLabException("GET /sdk/v1/flags returned no flags array");
                var next = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
                foreach (var f in flags.EnumerateArray())
                {
                    if (f.ValueKind == JsonValueKind.Object && f.TryGetProperty("key", out var k) && k.ValueKind == JsonValueKind.String)
                        next[k.GetString()!] = f;
                }
                var prev = _ruleset;
                var changed = next.Where(kv => !prev.TryGetValue(kv.Key, out var old) || ConfigVersion(old) != ConfigVersion(kv.Value))
                    .Select(kv => kv.Key).ToList();
                _ruleset = next;
                Volatile.Write(ref _etag, newEtag);
                _initialized = true;
                Emit(changed);
            }
            else
            {
                var ctx = _context;
                if (ctx is null) return;
                var payload = "{\"context\":" + ctx.ToJson() + "}";
                var (status, body, _) = await SendAsync(Request(HttpMethod.Post, "/sdk/v1/evaluate", payload)).ConfigureAwait(false);
                if (!Ok(status)) throw new RolloutLabException($"POST /sdk/v1/evaluate failed ({(int)status})", (int)status);
                var root = ParseBody(body);
                if (!root.TryGetProperty("results", out var results) || results.ValueKind != JsonValueKind.Object)
                    throw new RolloutLabException("POST /sdk/v1/evaluate returned no results");
                var next = new Dictionary<string, EvalResult>(StringComparer.Ordinal);
                foreach (var p in results.EnumerateObject())
                {
                    if (p.Value.ValueKind != JsonValueKind.Object) continue;
                    var r = p.Value;
                    JsonElement? value = r.TryGetProperty("value", out var v) ? v : Evaluator.JsonNull;
                    var variation = r.TryGetProperty("variation", out var vr) && vr.ValueKind == JsonValueKind.String ? vr.GetString() : null;
                    var reason = r.TryGetProperty("reason", out var rs) ? EvalReason.FromJson(rs) : EvalReason.Error(EvalErrorKind.MalformedFlag);
                    int? version = r.TryGetProperty("version", out var ver) && ver.ValueKind == JsonValueKind.Number && ver.TryGetInt32(out var vi) ? vi : (int?)null;
                    next[p.Name] = new EvalResult(p.Name, value, variation, reason, version);
                }
                var prev = _remote;
                var changed = next.Where(kv => !prev.TryGetValue(kv.Key, out var old) || old.Value?.GetRawText() != kv.Value.Value?.GetRawText())
                    .Select(kv => kv.Key).ToList();
                _remote = next;
                _initialized = true;
                Emit(changed);
            }
        }

        private static JsonElement ParseBody(string body)
        {
            try
            {
                using var doc = JsonDocument.Parse(body);
                if (doc.RootElement.ValueKind != JsonValueKind.Object) throw new RolloutLabException("expected a JSON object from the API");
                return doc.RootElement.Clone();
            }
            catch (JsonException e)
            {
                throw new RolloutLabException("the API returned invalid JSON: " + e.Message);
            }
        }

        private static string? ConfigVersion(JsonElement flag) =>
            flag.TryGetProperty("config", out var c) && c.ValueKind == JsonValueKind.Object && c.TryGetProperty("version", out var v) ? v.GetRawText() : null;

        private void Emit(List<string> keys)
        {
            if (keys.Count == 0) return;
            var handlers = FlagsChanged;
            if (handlers is null) return;
            var args = new FlagsChangedEventArgs(keys.AsReadOnly());
            foreach (EventHandler<FlagsChangedEventArgs> h in handlers.GetInvocationList())
            {
                try
                {
                    h(this, args);
                }
                catch (Exception e)
                {
                    ReportError(e);
                }
            }
        }

        /// <summary>Switches the default context, for example after sign-in. In remote mode this re-fetches.</summary>
        public async Task IdentifyAsync(EvalContext context)
        {
            _context = context ?? throw new ArgumentNullException(nameof(context));
            if (Mode == EvaluationMode.Remote) await RefreshAsync().ConfigureAwait(false);
        }

        private EvalResult Raw(string key, JsonElement? fallback, EvalContext? ctx)
        {
            EvalResult r;
            if (Mode == EvaluationMode.Local)
            {
                if (ctx is null) return new EvalResult(key, fallback, null, EvalReason.Error(EvalErrorKind.MalformedFlag), null);
                r = Evaluator.Evaluate(_ruleset.TryGetValue(key, out var flag) ? flag : (JsonElement?)null, ctx.ToJsonElement(), fallback);
            }
            else
            {
                r = _remote.TryGetValue(key, out var remote)
                    ? remote
                    : new EvalResult(key, fallback, null, EvalReason.Error(EvalErrorKind.FlagNotFound), null);
            }
            if (r.Reason.Kind == EvalReasonKind.Error && _bootstrap.TryGetValue(key, out var boot)) r = r.With(value: boot);
            return r;
        }

        /// <summary>The full result with the variation and reason. Useful for debugging and for logs.</summary>
        /// <param name="key">The flag key, such as <c>checkout.one-page</c>.</param>
        /// <param name="fallback">Returned when the flag is missing, can't be evaluated or isn't a <typeparamref name="T"/>.</param>
        /// <param name="context">The context to evaluate for. Defaults to <see cref="Context"/>.</param>
        public EvalDetail<T> Detail<T>(string key, T fallback, EvalContext? context = null)
        {
            var ctx = context ?? _context;
            var r = Raw(key, null, ctx);
            T value;
            if (r.Reason.Kind == EvalReasonKind.Error)
            {
                value = r.Value is { } bv && TypedValue.TryConvert<T>(bv, out var b, _options.JsonSerializerOptions) ? b : fallback;
            }
            else if (fallback is not null && TypedValue.TypeOf(fallback) != Js.TypeOf(r.Value ?? Evaluator.JsonNull) && !TypedValue.AcceptsAnyJson<T>())
            {
                r = r.With(reason: EvalReason.Error(EvalErrorKind.WrongType), keepValue: true);
                value = fallback;
            }
            else if (TypedValue.TryConvert<T>(r.Value ?? Evaluator.JsonNull, out var converted, _options.JsonSerializerOptions))
            {
                value = converted;
            }
            else
            {
                r = r.With(reason: EvalReason.Error(EvalErrorKind.WrongType), keepValue: true);
                value = fallback;
            }
            if (ctx != null && !string.IsNullOrEmpty(r.Variation)) RecordExposure(key, r, ctx.Key);
            return new EvalDetail<T>(key, value, r.Variation, r.Reason, r.Version);
        }

        /// <summary>The flag's value, or <paramref name="fallback"/> if it's missing, not loaded or not a
        /// <typeparamref name="T"/>. JSON flags deserialize into <typeparamref name="T"/> with System.Text.Json.</summary>
        public T Variation<T>(string key, T fallback, EvalContext? context = null) => Detail(key, fallback, context).Value;

        /// <summary>True only if the flag exists and serves <c>true</c>.</summary>
        public bool IsEnabled(string key, EvalContext? context = null) => Bool(key, false, context);

        /// <summary>A boolean flag's value.</summary>
        public bool Bool(string key, bool fallback = false, EvalContext? context = null) => Variation(key, fallback, context);

        /// <summary>A string flag's value.</summary>
        public string String(string key, string fallback, EvalContext? context = null) => Variation(key, fallback, context);

        /// <summary>A number flag's value.</summary>
        public double Number(string key, double fallback, EvalContext? context = null) => Variation(key, fallback, context);

        /// <summary>A JSON flag's value, deserialized into <typeparamref name="T"/> (a class, record, dictionary,
        /// list, <see cref="JsonElement"/> or <c>JsonNode</c>).</summary>
        public T Json<T>(string key, T fallback, EvalContext? context = null) => Variation(key, fallback, context);

        /// <summary>Every flag's value as JSON, for <paramref name="context"/> (local mode) or the current context
        /// (remote mode). Doesn't record exposures.</summary>
        public IReadOnlyDictionary<string, JsonElement> All(EvalContext? context = null)
        {
            var output = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            if (Mode == EvaluationMode.Remote)
            {
                foreach (var kv in _remote) output[kv.Key] = kv.Value.Value ?? Evaluator.JsonNull;
                return output;
            }
            var ctx = context ?? _context;
            if (ctx is null) return output;
            var json = ctx.ToJsonElement();
            foreach (var kv in _ruleset) output[kv.Key] = Evaluator.Evaluate(kv.Value, json).Value ?? Evaluator.JsonNull;
            return output;
        }

        /// <summary>Records a conversion or metric event for experiments, such as <c>checkout.completed</c>.</summary>
        public void Track(string metric, double? value = null, EvalContext? context = null)
        {
            var ctx = context ?? _context;
            if (ctx is null) return;
            lock (_eventsLock)
            {
                _queue.Add(new QueuedEvent("track", ctx.Key) { Metric = metric, Value = value });
            }
        }

        private void RecordExposure(string flagKey, EvalResult r, string contextKey)
        {
            var sk = flagKey + "\0" + r.Variation;
            lock (_eventsLock)
            {
                _served[sk] = _served.TryGetValue(sk, out var n) ? n + 1 : 1;
                if (!_seen.Add(sk + "\0" + contextKey)) return;
                if (_seen.Count > 50_000) _seen.Clear();
                var exposure = _options.ExposeAll || r.Reason.InRollout == true;
                _queue.Add(new QueuedEvent(exposure ? "exposure" : "evaluation", contextKey) { FlagKey = flagKey, Variation = r.Variation });
            }
        }

        /// <summary>Sends queued events now. Call before an app is suspended; <see cref="CloseAsync"/> calls it for
        /// you on shutdown. Throws <see cref="RolloutLabException"/> on HTTP errors, keeping the events for the next
        /// try.</summary>
        public async Task FlushAsync()
        {
            await _flushing.WaitAsync().ConfigureAwait(false);
            try
            {
                while (true)
                {
                    List<QueuedEvent> batch;
                    lock (_eventsLock)
                    {
                        if (_served.Count > 0)
                        {
                            var ctx = _context?.Key ?? "sdk";
                            foreach (var kv in _served)
                            {
                                var i = kv.Key.IndexOf('\0');
                                _queue.Add(new QueuedEvent("summary", ctx) { FlagKey = kv.Key.Substring(0, i), Variation = kv.Key.Substring(i + 1), Value = kv.Value });
                            }
                            _served.Clear();
                        }
                        if (_queue.Count == 0) return;
                        var n = Math.Min(_queue.Count, 1000);
                        batch = _queue.GetRange(0, n);
                        _queue.RemoveRange(0, n);
                    }
                    try
                    {
                        var (status, _, _) = await SendAsync(Request(HttpMethod.Post, "/sdk/v1/events", QueuedEvent.Serialize(batch))).ConfigureAwait(false);
                        if (!Ok(status)) throw new RolloutLabException($"POST /sdk/v1/events failed ({(int)status})", (int)status);
                    }
                    catch
                    {
                        // put events back (bounded) and surface the error
                        lock (_eventsLock)
                        {
                            var room = Math.Max(0, Math.Min(batch.Count, 5000 - _queue.Count));
                            _queue.InsertRange(0, batch.GetRange(0, room));
                        }
                        throw;
                    }
                }
            }
            finally
            {
                _flushing.Release();
            }
        }

        /// <summary>Stops polling, sends queued events and releases the HTTP client. Safe to call more than once.</summary>
        public async Task CloseAsync()
        {
            if (Interlocked.Exchange(ref _closed, 1) != 0) return;
            _closing.Cancel();
            try
            {
                await Task.WhenAll(_loops).ConfigureAwait(false);
            }
            catch
            {
                // loops end by cancellation
            }
            // _closing is cancelled, so give the final flush its own deadline.
            try
            {
                await FinalFlushAsync().ConfigureAwait(false);
            }
            catch (Exception e)
            {
                ReportError(e);
            }
            if (_ownsHttp) _http.Dispose();
        }

        private async Task FinalFlushAsync()
        {
            List<QueuedEvent> batch;
            lock (_eventsLock)
            {
                if (_served.Count > 0)
                {
                    var ctx = _context?.Key ?? "sdk";
                    foreach (var kv in _served)
                    {
                        var i = kv.Key.IndexOf('\0');
                        _queue.Add(new QueuedEvent("summary", ctx) { FlagKey = kv.Key.Substring(0, i), Variation = kv.Key.Substring(i + 1), Value = kv.Value });
                    }
                    _served.Clear();
                }
                batch = new List<QueuedEvent>(_queue);
                _queue.Clear();
            }
            for (var start = 0; start < batch.Count; start += 1000)
            {
                var part = batch.GetRange(start, Math.Min(1000, batch.Count - start));
                using var cts = new CancellationTokenSource(_options.RequestTimeout > TimeSpan.Zero ? _options.RequestTimeout : TimeSpan.FromSeconds(10));
                using var req = Request(HttpMethod.Post, "/sdk/v1/events", QueuedEvent.Serialize(part));
                using var res = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
                if (!Ok(res.StatusCode)) throw new RolloutLabException($"POST /sdk/v1/events failed ({(int)res.StatusCode})", (int)res.StatusCode);
            }
        }

        /// <summary>Same as <see cref="CloseAsync"/>.</summary>
        public async ValueTask DisposeAsync() => await CloseAsync().ConfigureAwait(false);

        /// <summary>Closes the client, waiting up to 10 seconds for queued events to be sent. Prefer
        /// <see cref="DisposeAsync"/> in async code.</summary>
        public void Dispose() => Task.Run(CloseAsync).Wait(TimeSpan.FromSeconds(10));

        private static JsonElement ToElement(object? value)
        {
            if (value is null) return Evaluator.JsonNull;
            if (value is JsonElement e) return e.Clone();
            return JsonSerializer.SerializeToElement(value, value.GetType());
        }

        private sealed class Unsubscriber : IDisposable
        {
            private Action? _dispose;
            public Unsubscriber(Action dispose) => _dispose = dispose;
            public void Dispose() => Interlocked.Exchange(ref _dispose, null)?.Invoke();
        }

        private sealed class QueuedEvent
        {
            public QueuedEvent(string type, string contextKey)
            {
                Type = type;
                ContextKey = contextKey;
                // Unix milliseconds, UTC.
                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            }

            public string Type { get; }
            public string ContextKey { get; }
            public long Ts { get; }
            public string? FlagKey { get; set; }
            public string? Variation { get; set; }
            public string? Metric { get; set; }
            public double? Value { get; set; }

            public static string Serialize(List<QueuedEvent> events)
            {
                using var stream = new MemoryStream();
                using (var w = new Utf8JsonWriter(stream))
                {
                    w.WriteStartObject();
                    w.WriteStartArray("events");
                    foreach (var e in events)
                    {
                        w.WriteStartObject();
                        w.WriteString("type", e.Type);
                        w.WriteString("contextKey", e.ContextKey);
                        if (e.FlagKey != null) w.WriteString("flagKey", e.FlagKey);
                        if (e.Type != "track") w.WriteString("variation", e.Variation);
                        if (e.Metric != null) w.WriteString("metric", e.Metric);
                        if (e.Value is { } v) w.WriteNumber("value", v);
                        w.WriteNumber("ts", e.Ts);
                        w.WriteEndObject();
                    }
                    w.WriteEndArray();
                    w.WriteEndObject();
                }
                return Encoding.UTF8.GetString(stream.ToArray());
            }
        }
    }

    /// <summary>A failed request to the Rollout Lab API. Passed to <see cref="RolloutLabOptions.OnError"/>.</summary>
    public sealed class RolloutLabException : Exception
    {
        /// <summary>Creates the exception.</summary>
        public RolloutLabException(string message, int? statusCode = null) : base("rolloutlab: " + message) => StatusCode = statusCode;

        /// <summary>The HTTP status, when the API answered.</summary>
        public int? StatusCode { get; }
    }
}
