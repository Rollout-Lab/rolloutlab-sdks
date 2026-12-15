package dev.rolloutlab.android

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.min
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds

/** How the client evaluates flags. */
public enum class Mode {
    /** Download the ruleset and evaluate in-process. Needs a server key (`rl_srv_…`). Not for apps you ship. */
    LOCAL,

    /** Ask the API to evaluate for the current context, so rules never leave the server. Use with a client key. */
    REMOTE,
}

/**
 * Feature flag client for Android apps (and any JVM program).
 *
 * Create one per app, usually in your `Application`, and reuse it. Flag reads never throw: on any problem they return
 * the fallback, and [detail] tells you why.
 *
 * ```kotlin
 * val flags = RolloutlabClient(sdkKey = "rl_cli_…", context = context(userId, "plan" to "pro"))
 * flags.isEnabled("checkout.one-page")
 * ```
 */
public class RolloutlabClient(
    /** Client key (`rl_cli_…`) for apps, or server key (`rl_srv_…`) for backends and tools. */
    public val sdkKey: String,
    baseUrl: String = "https://api.rolloutlab.dev",
    /** Defaults to [Mode.LOCAL] for `rl_srv_` keys and [Mode.REMOTE] otherwise. */
    mode: Mode? = null,
    /** The default context, usually the signed-in user or the device. Change it with [identify]. */
    context: EvalContext? = null,
    /** How often to refresh flags while the app is in the foreground. [Duration.ZERO] turns polling off. */
    public val pollInterval: Duration = 60.seconds,
    /** How often to send exposure and track events. [Duration.ZERO] turns the timer off. */
    public val flushInterval: Duration = 5.seconds,
    /** Values served before the first fetch completes (and for flags that error). */
    public val bootstrap: Map<String, Any?> = emptyMap(),
    /** Send an exposure for every evaluation, not only rollouts and experiments. */
    public val exposeAll: Boolean = false,
    /** Where to keep the last fetched flags between launches. On Android, use [SharedPreferencesFlagCache]. */
    public val cache: FlagCache? = null,
    /** Called with network, parsing and cache errors, on a background thread. Flag reads never throw. */
    public val onError: ((Throwable) -> Unit)? = null,
    /** How requests are sent. Inject one for tests or to use your own HTTP stack. */
    public val http: HttpTransport = UrlConnectionTransport(),
    /** Where network and timer work runs. Its threads never keep a JVM process alive. */
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    /** API base URL without a trailing slash. */
    public val baseUrl: String = baseUrl.trimEnd('/')

    public val mode: Mode = mode ?: if (sdkKey.startsWith("rl_srv_")) Mode.LOCAL else Mode.REMOTE

    private val lock = Any()
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val fetchMutex = Mutex()
    private val readyDeferred = CompletableDeferred<Unit>()

    @Volatile private var ctx: EvalContext? = context
    @Volatile private var ruleset: Map<String, Map<String, Any?>> = emptyMap()
    @Volatile private var remote: Map<String, EvalResult> = emptyMap()
    @Volatile private var etag: String? = null
    @Volatile private var fetched = false
    @Volatile private var lastFetchAt = 0L
    @Volatile private var closed = false
    @Volatile private var foreground = true

    private val queue = ArrayList<Map<String, Any?>>()
    private val seen = HashSet<String>()
    private val served = LinkedHashMap<String, Int>()
    private val listeners = ArrayList<(Set<String>) -> Unit>()
    private val states = HashMap<String, MutableList<FlagState>>()
    private var pollJob: Job? = null
    private var flushJob: Job? = null

    private val changeFlow = MutableSharedFlow<Set<String>>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** The keys whose values changed after each fetch, and after restoring the cache. */
    public val changes: SharedFlow<Set<String>> = changeFlow.asSharedFlow()

    private class FlagState(val fallback: Any?, val flow: MutableStateFlow<Any?>)

    init {
        scope.launch {
            restoreCache()
            try {
                refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                report(e)
            } finally {
                readyDeferred.complete(Unit)
            }
        }
        startTimers()
    }

    /** The current default context. */
    public val context: EvalContext? get() = ctx

    /** True once the first fetch has finished, whether it worked or not. */
    public val isReady: Boolean get() = readyDeferred.isCompleted

    /** Waits for the first fetch, whether it succeeds or fails. Never throws. */
    public suspend fun ready() {
        readyDeferred.await()
    }

    /** Waits up to [timeout] for the first fetch. Returns false if it timed out (reads serve fallbacks until then). */
    public suspend fun ready(timeout: Duration): Boolean = withTimeoutOrNull(timeout) { readyDeferred.await() } != null

    /** Blocking [ready] for Java and command-line programs. Don't call it on Android's main thread. */
    public fun awaitReady(timeout: Duration = 10.seconds): Boolean = runBlocking { ready(timeout) }

    // ---- fetching -------------------------------------------------------------------------------------------------

    private fun headers(): Map<String, String> = mapOf(
        "x-rolloutlab-key" to sdkKey,
        "content-type" to "application/json",
        "accept" to "application/json",
        "user-agent" to USER_AGENT,
    )

    private suspend fun send(request: HttpRequest): HttpResponse = withContext(dispatcher) { http.execute(request) }

    /**
     * Re-fetches flags now and emits on [changes] with the keys whose values changed. Throws [RolloutlabException] or
     * an [java.io.IOException] on failure (the polling timer reports those to [onError] instead).
     */
    public suspend fun refresh() {
        if (closed) return
        fetchMutex.withLock {
            if (mode == Mode.LOCAL) {
                val h = headers().toMutableMap()
                etag?.let { h["if-none-match"] = it }
                val res = send(HttpRequest("GET", "$baseUrl/sdk/v1/flags", h, null))
                if (res.status == 304) {
                    markFetched()
                    return
                }
                if (res.status !in 200..299) throw RolloutlabException("GET /sdk/v1/flags failed (${res.status})")
                val body = Json.parse(res.body) as? Map<*, *> ?: throw RolloutlabException("unexpected /sdk/v1/flags response")
                val flags = flagList(body["flags"])
                etag = res.headers["etag"]
                applyRuleset(flags)
                markFetched()
                saveCache(mapOf("flags" to flags, "etag" to etag))
            } else {
                val c = ctx ?: return
                val res = send(HttpRequest("POST", "$baseUrl/sdk/v1/evaluate", headers(), Json.stringify(mapOf("context" to c))))
                if (res.status !in 200..299) throw RolloutlabException("POST /sdk/v1/evaluate failed (${res.status})")
                val body = Json.parse(res.body) as? Map<*, *> ?: throw RolloutlabException("unexpected /sdk/v1/evaluate response")
                val raw = body["results"] as? Map<*, *> ?: throw RolloutlabException("unexpected /sdk/v1/evaluate response")
                // identify() switched users while this was in flight: these values are for the old one
                if (ctx !== c) return
                applyRemote(raw)
                markFetched()
                saveCache(mapOf("contextKey" to contextKey(c), "results" to raw))
            }
        }
    }

    private fun markFetched() {
        fetched = true
        lastFetchAt = System.currentTimeMillis()
    }

    @Suppress("UNCHECKED_CAST")
    private fun flagList(v: Any?): List<Map<String, Any?>> =
        (v as? List<*> ?: throw RolloutlabException("flags must be a list")).map {
            it as? Map<String, Any?> ?: throw RolloutlabException("flag must be an object")
        }

    private fun applyRuleset(flags: List<Map<String, Any?>>) {
        fun version(f: Map<String, Any?>?): Any? = (f?.get("config") as? Map<*, *>)?.get("version")
        val old = ruleset
        val next = LinkedHashMap<String, Map<String, Any?>>()
        val changed = LinkedHashSet<String>()
        for (f in flags) {
            val key = f["key"] as? String ?: continue
            if (!old.containsKey(key) || version(old[key]) != version(f)) changed.add(key)
            next[key] = f
        }
        ruleset = next
        emit(changed)
    }

    private fun applyRemote(raw: Map<*, *>) {
        val old = remote
        val next = LinkedHashMap<String, EvalResult>()
        for ((k, v) in raw) if (k is String && v is Map<*, *>) next[k] = EvalResult.fromMap(k, v)
        val changed = next.keys.filterTo(LinkedHashSet()) { k ->
            old[k]?.let { Json.stringify(it.value) != Json.stringify(next[k]!!.value) } ?: true
        }
        remote = next
        emit(changed)
    }

    private fun emit(keys: Set<String>) {
        if (keys.isEmpty()) return
        val frozen = keys.toSet()
        updateStates(frozen)
        changeFlow.tryEmit(frozen)
        val ls = synchronized(lock) { listeners.toList() }
        for (l in ls) {
            try {
                l(frozen)
            } catch (e: Exception) {
                report(e)
            }
        }
    }

    // ---- offline cache --------------------------------------------------------------------------------------------

    private val cacheId: String get() = java.lang.Long.toHexString(Bucketing.hash32(sdkKey))

    private fun saveCache(data: Map<String, Any?>) {
        val c = cache ?: return
        try {
            c.write(Json.stringify(mapOf("v" to 1, "sdk" to cacheId, "mode" to mode.name.lowercase()) + data))
        } catch (e: Exception) {
            report(e)
        }
    }

    private fun restoreCache() {
        val c = cache ?: return
        try {
            val s = c.read() ?: return
            if (fetched) return
            val data = Json.parse(s) as? Map<*, *> ?: return
            if ((data["v"] as? Number)?.toInt() != 1 || data["sdk"] != cacheId || data["mode"] != mode.name.lowercase()) return
            if (mode == Mode.LOCAL) {
                etag = data["etag"] as? String
                applyRuleset(flagList(data["flags"]))
            } else {
                // values were evaluated for one context; only reuse them for the same one
                val cur = ctx ?: return
                if (data["contextKey"] != contextKey(cur)) return
                applyRemote(data["results"] as? Map<*, *> ?: return)
            }
        } catch (e: Exception) {
            report(e)
        }
    }

    // ---- reading flags --------------------------------------------------------------------------------------------

    /**
     * Switches the default context, for example after sign-in or sign-out. In remote mode this fetches values for the
     * new context before returning (and throws if that fails; the old values are cleared either way).
     */
    public suspend fun identify(context: EvalContext) {
        ctx = context
        if (mode == Mode.REMOTE) {
            refresh()
        } else {
            updateStates(null)
        }
    }

    /** Full evaluation result with the variation and reason. Useful for debugging and logging. */
    @JvmOverloads
    public fun detail(key: String, fallback: Any?, context: EvalContext? = null): EvalResult {
        val c = context ?: ctx
        var r: EvalResult = try {
            if (mode == Mode.LOCAL) {
                if (c == null) {
                    return EvalResult(key, fallback, null, EvalReason.error(ErrorKind.MALFORMED_FLAG))
                }
                Evaluator.evaluate(ruleset[key], c, fallback)
            } else {
                remote[key] ?: EvalResult(key, fallback, null, EvalReason.error(ErrorKind.FLAG_NOT_FOUND))
            }
        } catch (e: Exception) {
            report(e)
            EvalResult(key, fallback, null, EvalReason.error(ErrorKind.MALFORMED_FLAG))
        }
        if (r.reason.kind == ReasonKind.ERROR && bootstrap.containsKey(key)) r = r.copy(value = bootstrap[key])
        if (r.reason.kind != ReasonKind.ERROR && fallback != null && Js.typeOf(fallback) != Js.typeOf(r.value)) {
            r = r.copy(value = fallback, reason = EvalReason.error(ErrorKind.WRONG_TYPE))
        }
        if (c != null && !r.variation.isNullOrEmpty()) recordExposure(key, r, contextKey(c))
        return r.copy(flagKey = key)
    }

    /** The flag's value, or [fallback] if it's missing, not loaded yet or of another type. */
    @JvmOverloads
    public fun variation(key: String, fallback: Any?, context: EvalContext? = null): Any? = detail(key, fallback, context).value

    /** A boolean flag's value. */
    @JvmOverloads
    public fun bool(key: String, fallback: Boolean = false, context: EvalContext? = null): Boolean =
        detail(key, fallback, context).value as? Boolean ?: fallback

    /** True only if the flag exists and serves `true`. */
    @JvmOverloads
    public fun isEnabled(key: String, context: EvalContext? = null): Boolean = bool(key, false, context)

    /** A string flag's value. */
    @JvmOverloads
    public fun string(key: String, fallback: String, context: EvalContext? = null): String =
        detail(key, fallback, context).value as? String ?: fallback

    /** A number flag's value. */
    @JvmOverloads
    public fun number(key: String, fallback: Double, context: EvalContext? = null): Double =
        (detail(key, fallback, context).value as? Number)?.toDouble() ?: fallback

    /** A number flag's value, truncated to an [Int]. */
    @JvmOverloads
    public fun int(key: String, fallback: Int, context: EvalContext? = null): Int =
        (detail(key, fallback, context).value as? Number)?.toInt() ?: fallback

    /** A JSON flag's value: a `Map<String, Any?>` or `List<Any?>` (numbers inside are [Double]). */
    @JvmOverloads
    public fun <T : Any> json(key: String, fallback: T, context: EvalContext? = null): T {
        val v = detail(key, fallback, context).value
        @Suppress("UNCHECKED_CAST")
        return when {
            fallback is Map<*, *> && v is Map<*, *> -> v as T
            fallback is List<*> && v is List<*> -> v as T
            else -> fallback
        }
    }

    /** Every flag's value for [context] (local mode) or for the current context (remote mode). */
    @JvmOverloads
    public fun all(context: EvalContext? = null): Map<String, Any?> {
        if (mode == Mode.REMOTE) return remote.mapValues { it.value.value }
        val c = context ?: ctx ?: return emptyMap()
        return ruleset.mapValues { Evaluator.evaluate(it.value, c).value }
    }

    /**
     * A [StateFlow] of one flag's value for the default context, for Jetpack Compose:
     * `val onePage by flags.state("checkout.one-page", false).collectAsState()`.
     *
     * It updates after each fetch and after [identify]. Values of another type than [fallback] serve the fallback.
     */
    public fun <T> state(key: String, fallback: T): StateFlow<T> {
        val flow = synchronized(lock) {
            val list = states.getOrPut(key) { ArrayList() }
            list.firstOrNull { it.fallback == fallback }?.flow
                ?: MutableStateFlow(typed(key, fallback)).also { list.add(FlagState(fallback, it)) }
        }
        @Suppress("UNCHECKED_CAST")
        return (flow as MutableStateFlow<T>).asStateFlow()
    }

    private fun typed(key: String, fallback: Any?): Any? {
        val v = detail(key, fallback).value
        return if (fallback == null || Js.typeOf(v) == Js.typeOf(fallback)) {
            if (fallback is Int && v is Number) v.toInt() else if (fallback is Double && v is Number) v.toDouble() else v
        } else {
            fallback
        }
    }

    private fun updateStates(keys: Set<String>?) {
        val targets = synchronized(lock) {
            states.filterKeys { keys == null || it in keys }.flatMap { (k, l) -> l.map { k to it } }
        }
        for ((k, s) in targets) s.flow.value = typed(k, s.fallback)
    }

    /** Calls [listener] with the keys that changed, on a background thread. Returns a function that removes it. */
    public fun onChange(listener: (Set<String>) -> Unit): () -> Unit {
        synchronized(lock) { listeners.add(listener) }
        return { synchronized(lock) { listeners.remove(listener) } }
    }

    // ---- events ---------------------------------------------------------------------------------------------------

    private fun contextKey(c: EvalContext): String = Js.string(c["key"] ?: Js.Undefined)

    /** Records a conversion or metric event for experiments, such as `track("purchase", 49.0)`. */
    @JvmOverloads
    public fun track(metric: String, value: Number? = null, context: EvalContext? = null) {
        val c = context ?: ctx ?: return
        val e = LinkedHashMap<String, Any?>()
        e["type"] = "track"
        e["metric"] = metric
        if (value != null) e["value"] = value.toDouble()
        e["contextKey"] = contextKey(c)
        e["ts"] = System.currentTimeMillis()
        synchronized(lock) { enqueue(e) }
    }

    private fun enqueue(e: Map<String, Any?>) {
        if (queue.size >= MAX_QUEUE) queue.removeAt(0)
        queue.add(e)
    }

    private fun recordExposure(flagKey: String, r: EvalResult, contextKey: String) {
        synchronized(lock) {
            val sk = "$flagKey\u0000${r.variation}"
            served[sk] = (served[sk] ?: 0) + 1
            if (!seen.add("$sk\u0000$contextKey")) return
            if (seen.size > 50_000) seen.clear()
            val exposure = exposeAll || r.reason.inRollout == true
            enqueue(
                linkedMapOf(
                    "type" to if (exposure) "exposure" else "evaluation",
                    "flagKey" to flagKey,
                    "variation" to r.variation,
                    "contextKey" to contextKey,
                    "ts" to System.currentTimeMillis(),
                ),
            )
        }
    }

    /** Sends queued events now. The SDK also does this every [flushInterval] and when the app goes to the background. */
    public suspend fun flush() {
        while (true) {
            val batch = synchronized(lock) {
                if (served.isNotEmpty()) {
                    val c = ctx?.let { contextKey(it) } ?: "sdk"
                    val now = System.currentTimeMillis()
                    for ((k, n) in served) {
                        val i = k.indexOf('\u0000')
                        enqueue(
                            linkedMapOf(
                                "type" to "summary",
                                "flagKey" to k.substring(0, i),
                                "variation" to k.substring(i + 1),
                                "value" to n,
                                "contextKey" to c,
                                "ts" to now,
                            ),
                        )
                    }
                    served.clear()
                }
                if (queue.isEmpty()) return
                val n = min(queue.size, MAX_BATCH)
                val b = ArrayList(queue.subList(0, n))
                queue.subList(0, n).clear()
                b
            }
            try {
                val res = send(HttpRequest("POST", "$baseUrl/sdk/v1/events", headers(), Json.stringify(mapOf("events" to batch))))
                if (res.status !in 200..299) throw RolloutlabException("POST /sdk/v1/events failed (${res.status})")
            } catch (e: Throwable) {
                // put events back (bounded) and surface the error
                synchronized(lock) {
                    val room = (MAX_QUEUE - queue.size).coerceIn(0, batch.size)
                    queue.addAll(0, batch.subList(0, room))
                }
                throw e
            }
        }
    }

    // ---- timers and app lifecycle ---------------------------------------------------------------------------------

    private fun startTimers() {
        synchronized(lock) {
            if (closed) return
            if (pollInterval > Duration.ZERO && pollJob?.isActive != true) {
                pollJob = scope.launch {
                    var failures = 0
                    while (isActive) {
                        delay(backoff(failures))
                        failures = try {
                            refresh()
                            0
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            report(e)
                            failures + 1
                        }
                    }
                }
            }
            if (flushInterval > Duration.ZERO && flushJob?.isActive != true) {
                flushJob = scope.launch {
                    while (isActive) {
                        delay(flushInterval)
                        guard { flush() }
                    }
                }
            }
        }
    }

    /** The poll delay after [failures] failed fetches in a row: doubles each time, up to 5 minutes. */
    private fun backoff(failures: Int): Duration {
        if (failures == 0) return pollInterval
        val cap = maxOf(pollInterval, 5.minutes)
        return minOf(pollInterval * (1 shl min(failures, 10)).toDouble(), cap)
    }

    private suspend fun guard(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            report(e)
        }
    }

    /**
     * Call when the app goes to the background: stops polling and sends queued events. [bindToLifecycle] does this
     * for you on Android.
     */
    public fun onAppBackground() {
        if (closed) return
        synchronized(lock) {
            foreground = false
            pollJob?.cancel()
            flushJob?.cancel()
            pollJob = null
            flushJob = null
        }
        scope.launch { guard { flush() } }
    }

    /**
     * Call when the app comes back to the foreground: refreshes if the values are older than [pollInterval] and
     * restarts the timers. [bindToLifecycle] does this for you on Android.
     */
    public fun onAppForeground() {
        if (closed) return
        val wasForeground = synchronized(lock) { foreground.also { foreground = true } }
        if (!wasForeground && pollInterval > Duration.ZERO &&
            System.currentTimeMillis() - lastFetchAt >= pollInterval.inWholeMilliseconds
        ) {
            scope.launch { guard { refresh() } }
        }
        startTimers()
    }

    private fun report(e: Throwable) {
        try {
            onError?.invoke(e)
        } catch (_: Exception) {
        }
    }

    /** Stops polling and sends queued events. The client can't be used for fetching afterwards. */
    public suspend fun close() {
        if (closed) return
        closed = true
        synchronized(lock) {
            pollJob?.cancel()
            flushJob?.cancel()
        }
        guard { flush() }
        scope.cancel()
    }

    /** Blocking [close] for Java and command-line programs. Don't call it on Android's main thread. */
    public fun closeBlocking() {
        runBlocking { close() }
    }

    public companion object {
        /** This SDK's version. */
        public const val VERSION: String = "0.1.0"
        internal const val USER_AGENT: String = "rolloutlab-android/$VERSION"
        private const val MAX_BATCH = 1000
        private const val MAX_QUEUE = 5000
    }
}
