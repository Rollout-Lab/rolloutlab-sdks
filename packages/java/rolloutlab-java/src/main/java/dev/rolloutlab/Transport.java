package dev.rolloutlab;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import org.jspecify.annotations.Nullable;

/**
 * Sends the SDK's HTTP requests. The default uses {@link HttpClient}. Supply your own to route through another HTTP
 * stack or, in tests, to serve flags without a network:
 *
 * <pre>{@code
 * Transport offline = req -> req.getUrl().endsWith("/sdk/v1/flags")
 *     ? new Transport.Response(200, Map.of(), flagsJson)
 *     : new Transport.Response(202, Map.of(), "");
 * }</pre>
 */
@FunctionalInterface
public interface Transport {
  /** Sends one request. Throw on network errors; return non-2xx statuses as a {@link Response}. */
  Response send(Request request) throws IOException, InterruptedException;

  /** A transport backed by a new {@link HttpClient} with the given timeout for connecting and for each request. */
  static Transport httpClient(Duration timeout) {
    HttpClient client = HttpClient.newBuilder().connectTimeout(timeout).build();
    return httpClient(client, timeout);
  }

  /** A transport backed by your {@link HttpClient}. */
  static Transport httpClient(HttpClient client, Duration timeout) {
    return req -> {
      HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(req.getUrl())).timeout(timeout);
      for (Map.Entry<String, String> h : req.getHeaders().entrySet()) {
        // HttpClient sets these itself and rejects them as restricted headers
        if (!h.getKey().equalsIgnoreCase("content-length") && !h.getKey().equalsIgnoreCase("host")) {
          b.header(h.getKey(), h.getValue());
        }
      }
      String body = req.getBody();
      b.method(req.getMethod(), body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
      HttpResponse<String> res = client.send(b.build(), HttpResponse.BodyHandlers.ofString());
      Map<String, String> headers = new LinkedHashMap<>();
      res.headers().map().forEach((k, v) -> {
        if (!v.isEmpty()) headers.put(k, v.get(0));
      });
      return new Response(res.statusCode(), headers, res.body());
    };
  }

  /** An HTTP request from the SDK. */
  final class Request {
    private final String method;
    private final String url;
    private final Map<String, String> headers;
    private final @Nullable String body;

    public Request(String method, String url, Map<String, String> headers, @Nullable String body) {
      this.method = Objects.requireNonNull(method);
      this.url = Objects.requireNonNull(url);
      this.headers = Collections.unmodifiableMap(new LinkedHashMap<>(headers));
      this.body = body;
    }

    /** {@code GET} or {@code POST}. */
    public String getMethod() {
      return method;
    }

    public String getUrl() {
      return url;
    }

    public Map<String, String> getHeaders() {
      return headers;
    }

    /** The JSON body, or null for GET. */
    public @Nullable String getBody() {
      return body;
    }
  }

  /** An HTTP response. */
  final class Response {
    private final int status;
    private final Map<String, String> headers;
    private final String body;

    /** Header names are matched case-insensitively. */
    public Response(int status, Map<String, String> headers, @Nullable String body) {
      this.status = status;
      Map<String, String> h = new LinkedHashMap<>();
      headers.forEach((k, v) -> h.put(k.toLowerCase(Locale.ROOT), v));
      this.headers = Collections.unmodifiableMap(h);
      this.body = body == null ? "" : body;
    }

    public int getStatus() {
      return status;
    }

    /** The header's value, or null. Case-insensitive. */
    public @Nullable String header(String name) {
      return headers.get(name.toLowerCase(Locale.ROOT));
    }

    public String getBody() {
      return body;
    }
  }
}
