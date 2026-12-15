package dev.rolloutlab.android

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** One HTTP request the SDK makes. */
public class HttpRequest(
    public val method: String,
    public val url: String,
    public val headers: Map<String, String>,
    /** UTF-8 JSON body, or null for GET. */
    public val body: String?,
)

/** The response to an [HttpRequest]. Header names are lowercase. */
public class HttpResponse(
    public val status: Int,
    public val body: String,
    public val headers: Map<String, String> = emptyMap(),
)

/**
 * How the SDK talks to the Rollout Lab API. The default uses [HttpURLConnection], so the SDK needs no HTTP library.
 * Inject your own for tests, or to route requests through OkHttp, a proxy or a certificate-pinned client.
 *
 * Called on a background thread. Blocking is fine. Throw on network failure.
 */
public fun interface HttpTransport {
    @Throws(IOException::class)
    public fun execute(request: HttpRequest): HttpResponse
}

/** The default [HttpTransport]: [HttpURLConnection] with 10 second timeouts. */
public class UrlConnectionTransport(
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 10_000,
) : HttpTransport {
    override fun execute(request: HttpRequest): HttpResponse {
        val conn = URL(request.url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = request.method
            conn.connectTimeout = connectTimeoutMs
            conn.readTimeout = readTimeoutMs
            conn.useCaches = false
            for ((k, v) in request.headers) conn.setRequestProperty(k, v)
            if (request.body != null) {
                val bytes = request.body.toByteArray(Charsets.UTF_8)
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
            }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            val body = stream?.use { input ->
                val out = ByteArrayOutputStream()
                input.copyTo(out)
                out.toString("UTF-8")
            } ?: ""
            val headers = conn.headerFields.orEmpty()
                .filterKeys { it != null }
                .mapKeys { it.key.lowercase() }
                .mapValues { it.value.joinToString(", ") }
            return HttpResponse(status, body, headers)
        } finally {
            conn.disconnect()
        }
    }
}
