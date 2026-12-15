package dev.rolloutlab.android

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Test
import java.io.IOException
import java.util.Collections
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration

private fun flag(key: String, on: Boolean, version: Int = 1) = mapOf(
    "key" to key,
    "kind" to "boolean",
    "variations" to listOf(mapOf("key" to "off", "value" to false), mapOf("key" to "on", "value" to true)),
    "config" to mapOf("enabled" to on, "offVariation" to "off", "fallthrough" to mapOf("variation" to "on"), "version" to version),
)

private val rollout = mapOf(
    "key" to "search",
    "kind" to "string",
    "variations" to listOf(mapOf("key" to "a", "value" to "classic"), mapOf("key" to "b", "value" to "new")),
    "config" to mapOf(
        "enabled" to true,
        "offVariation" to "a",
        "fallthrough" to mapOf("rollout" to listOf(mapOf("variation" to "a", "weight" to 50), mapOf("variation" to "b", "weight" to 50))),
        "version" to 3,
    ),
)

/** Answers requests from a handler and records them. */
private class FakeHttp(var handler: (HttpRequest) -> HttpResponse) : HttpTransport {
    val requests: MutableList<HttpRequest> = Collections.synchronizedList(ArrayList())
    override fun execute(request: HttpRequest): HttpResponse {
        requests.add(request)
        return handler(request)
    }
    fun events(): List<Map<*, *>> = requests.filter { it.url.endsWith("/sdk/v1/events") }
        .flatMap { (Json.parse(it.body!!) as Map<*, *>)["events"] as List<*> }.map { it as Map<*, *> }
}

private fun json(v: Any?, status: Int = 200, headers: Map<String, String> = emptyMap()) = HttpResponse(status, Json.stringify(v), headers)

private fun client(
    http: HttpTransport,
    key: String = "rl_srv_test",
    context: EvalContext? = null,
    cache: FlagCache? = null,
    bootstrap: Map<String, Any?> = emptyMap(),
    errors: MutableList<Throwable>? = null,
) = RolloutlabClient(
    sdkKey = key,
    baseUrl = "https://api.test/",
    context = context,
    pollInterval = Duration.ZERO,
    flushInterval = Duration.ZERO,
    cache = cache,
    bootstrap = bootstrap,
    onError = { errors?.add(it) },
    http = http,
)

class ClientTest {
    @Test
    fun `local mode evaluates the downloaded ruleset and uses the etag`() = runBlocking {
        val http = FakeHttp { req ->
            if (req.headers["if-none-match"] == "\"v1\"") HttpResponse(304, "")
            else json(mapOf("flags" to listOf(flag("banner", true), rollout)), headers = mapOf("etag" to "\"v1\""))
        }
        val flags = client(http)
        assertEquals(Mode.LOCAL, flags.mode)
        flags.ready()
        val user = context("user-1", "plan" to "pro")
        assertTrue(flags.isEnabled("banner", user))
        assertEquals(ReasonKind.FALLTHROUGH, flags.detail("banner", false, user).reason.kind)
        val d = flags.detail("search", "classic", user)
        assertEquals(true, d.reason.inRollout)
        assertEquals("https://api.test/sdk/v1/flags", http.requests[0].url)
        assertEquals("rl_srv_test", http.requests[0].headers["x-rolloutlab-key"])
        flags.refresh()
        assertEquals("\"v1\"", http.requests[1].headers["if-none-match"])
        assertEquals(mapOf("banner" to true, "search" to d.value), flags.all(user))
        flags.close()
    }

    @Test
    fun `remote mode posts the context and identify refetches`() = runBlocking {
        val http = FakeHttp { req ->
            val ctx = (Json.parse(req.body!!) as Map<*, *>)["context"] as Map<*, *>
            val on = ctx["key"] == "user-2"
            json(mapOf("results" to mapOf("beta" to mapOf("flagKey" to "beta", "value" to on, "variation" to if (on) "on" else "off", "reason" to mapOf("kind" to "RULE_MATCH", "ruleId" to "r1", "inRollout" to false)))))
        }
        val flags = client(http, key = "rl_cli_test", context = context("user-1"))
        assertEquals(Mode.REMOTE, flags.mode)
        flags.ready()
        // registered after the first fetch, which may finish before this line: only count identify()'s change
        val changed = mutableListOf<Set<String>>()
        flags.onChange { changed.add(it) }
        assertFalse(flags.isEnabled("beta"))
        assertEquals("POST", http.requests[0].method)
        assertEquals("https://api.test/sdk/v1/evaluate", http.requests[0].url)
        val state = flags.state("beta", false)
        assertFalse(state.value)
        flags.identify(context("user-2", "plan" to "team"))
        assertTrue(flags.isEnabled("beta"))
        assertTrue(state.value)
        assertEquals(EvalReason(ReasonKind.RULE_MATCH, ruleId = "r1", inRollout = false), flags.detail("beta", false).reason)
        assertEquals(listOf(setOf("beta")), changed)
        flags.close()
    }

    @Test
    fun `reads never throw and explain errors`() = runBlocking {
        val http = FakeHttp { json(mapOf("results" to mapOf("name" to mapOf("value" to "x", "variation" to "a", "reason" to mapOf("kind" to "FALLTHROUGH"))))) }
        val flags = client(http, key = "rl_cli_test", context = context("u"), bootstrap = mapOf("boot" to true))
        flags.ready()
        assertEquals(ErrorKind.WRONG_TYPE, flags.detail("name", false).reason.errorKind)
        assertEquals(7, flags.int("name", 7))
        assertEquals(ErrorKind.FLAG_NOT_FOUND, flags.detail("nope", "f").reason.errorKind)
        assertEquals("f", flags.string("nope", "f"))
        assertTrue(flags.bool("boot"))
        assertEquals(mapOf("a" to 1), flags.json("nope", mapOf("a" to 1)))
        flags.close()
    }

    @Test
    fun `network errors go to onError and ready still completes`() = runBlocking {
        val errors = mutableListOf<Throwable>()
        val flags = client(FakeHttp { throw IOException("offline") }, errors = errors)
        assertTrue(flags.ready(Duration.parse("5s")))
        assertEquals("offline", errors.single().message)
        assertFalse(flags.isEnabled("banner", context("u")))
        flags.close()
    }

    @Test
    fun `exposures are deduped, serves are summarised and track events are sent`() = runBlocking {
        val http = FakeHttp { req ->
            if (req.url.endsWith("/flags")) json(mapOf("flags" to listOf(flag("banner", true), rollout))) else HttpResponse(202, "{}")
        }
        val flags = client(http)
        flags.ready()
        val user = context("user-1")
        repeat(3) { flags.isEnabled("banner", user) }
        flags.string("search", "classic", user)
        flags.track("checkout.completed", 49, user)
        flags.flush()
        val events = http.events()
        assertEquals(listOf("evaluation", "exposure", "track", "summary", "summary"), events.map { it["type"] })
        assertEquals(49.0, events[2]["value"])
        assertEquals(3.0, events.first { it["type"] == "summary" && it["flagKey"] == "banner" }["value"])
        assertEquals("sdk", events[3]["contextKey"])
        flags.close()
    }

    @Test
    fun `failed flushes keep events for the next try`() = runBlocking {
        var up = false
        val http = FakeHttp { req ->
            when {
                req.url.endsWith("/flags") -> json(mapOf("flags" to emptyList<Any>()))
                !up -> HttpResponse(503, "")
                else -> HttpResponse(202, "")
            }
        }
        val flags = client(http)
        flags.ready()
        repeat(1500) { flags.track("m$it", context = context("u")) }
        val failed = runCatching { flags.flush() }
        assertTrue(failed.isFailure)
        up = true
        flags.flush()
        val sent = http.requests.filter { it.url.endsWith("/events") }.drop(1)
        assertEquals(listOf(1000, 500), sent.map { ((Json.parse(it.body!!) as Map<*, *>)["events"] as List<*>).size })
        flags.close()
    }

    @Test
    fun `cached values serve a cold start without network`() = runBlocking {
        val cache = MemoryFlagCache()
        val online = FakeHttp { json(mapOf("results" to mapOf("beta" to mapOf("value" to true, "variation" to "on", "reason" to mapOf("kind" to "FALLTHROUGH"))))) }
        client(online, key = "rl_cli_a", context = context("u1"), cache = cache).apply { ready(); close() }

        val offline = FakeHttp { throw IOException("offline") }
        val again = client(offline, key = "rl_cli_a", context = context("u1"), cache = cache)
        again.ready()
        assertTrue(again.isEnabled("beta"))
        again.close()

        // another user, or another key, doesn't reuse them
        val otherUser = client(offline, key = "rl_cli_a", context = context("u2"), cache = cache)
        otherUser.ready()
        assertFalse(otherUser.isEnabled("beta"))
        otherUser.close()
        val otherKey = client(offline, key = "rl_cli_b", context = context("u1"), cache = cache)
        otherKey.ready()
        assertFalse(otherKey.isEnabled("beta"))
        otherKey.close()
    }

    @Test
    fun `local mode needs a context`() = runBlocking {
        val flags = client(FakeHttp { json(mapOf("flags" to listOf(flag("banner", true)))) })
        flags.ready()
        assertEquals(ErrorKind.MALFORMED_FLAG, flags.detail("banner", false).reason.errorKind)
        flags.identify(context("u"))
        assertTrue(flags.isEnabled("banner"))
        flags.close()
    }

    @Test
    fun `going to the background flushes events`() = runBlocking {
        val http = FakeHttp { req -> if (req.url.endsWith("/flags")) json(mapOf("flags" to emptyList<Any>())) else HttpResponse(202, "") }
        val flags = RolloutlabClient(sdkKey = "rl_srv_x", http = http, pollInterval = Duration.parse("1h"), flushInterval = Duration.parse("1h"))
        flags.ready()
        flags.track("m", context = context("u"))
        val tracker = ForegroundTracker(flags)
        tracker.onActivityStarted(null)
        tracker.onActivityStopped(null)
        var waited = 0
        while (http.events().isEmpty() && waited++ < 100) Thread.sleep(20)
        assertEquals("m", http.events().single()["metric"])
        tracker.onActivityStarted(null)
        flags.close()
    }

    @Test
    fun `context builder and reason text`() {
        assertEquals(mapOf("key" to "u", "plan" to "pro"), context("u", "plan" to "pro"))
        assertEquals("RULE_MATCH paid-plans", EvalReason(ReasonKind.RULE_MATCH, "paid-plans", false).toString())
        assertEquals("FALLTHROUGH rollout", EvalReason(ReasonKind.FALLTHROUGH, inRollout = true).toString())
        assertNull(EvalReason(ReasonKind.OFF).ruleId)
    }
}
