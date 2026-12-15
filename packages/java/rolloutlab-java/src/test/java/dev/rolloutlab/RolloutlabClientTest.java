package dev.rolloutlab;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.rolloutlab.core.EvalReason;
import dev.rolloutlab.core.EvalResult;
import dev.rolloutlab.core.Json;
import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

@SuppressWarnings("unchecked")
class RolloutlabClientTest {
  static final String FLAGS =
      "{\"flags\":["
          + "{\"key\":\"new-checkout\",\"kind\":\"boolean\",\"variations\":[{\"key\":\"off\",\"value\":false},{\"key\":\"on\",\"value\":true}],"
          + "\"config\":{\"enabled\":true,\"offVariation\":\"off\",\"rules\":[{\"id\":\"pro\",\"clauses\":[{\"attribute\":\"plan\",\"op\":\"in\",\"values\":[\"pro\"]}],\"serve\":{\"variation\":\"on\"}}],\"fallthrough\":{\"variation\":\"off\"},\"version\":3}},"
          + "{\"key\":\"layout\",\"kind\":\"string\",\"variations\":[{\"key\":\"a\",\"value\":\"classic\"},{\"key\":\"b\",\"value\":\"one-page\"}],"
          + "\"config\":{\"enabled\":true,\"offVariation\":\"a\",\"fallthrough\":{\"rollout\":[{\"variation\":\"a\",\"weight\":1},{\"variation\":\"b\",\"weight\":1}]},\"version\":1}},"
          + "{\"key\":\"limits\",\"kind\":\"json\",\"variations\":[{\"key\":\"x\",\"value\":{\"max\":5}},{\"key\":\"y\",\"value\":{\"max\":9}}],"
          + "\"config\":{\"enabled\":true,\"offVariation\":\"x\",\"fallthrough\":{\"variation\":\"y\"},\"version\":1}},"
          + "{\"key\":\"rate\",\"kind\":\"number\",\"variations\":[{\"key\":\"x\",\"value\":0.25},{\"key\":\"y\",\"value\":3}],"
          + "\"config\":{\"enabled\":true,\"offVariation\":\"x\",\"fallthrough\":{\"variation\":\"y\"},\"version\":1}}"
          + "]}";

  /** Records requests and answers like the API. */
  static final class FakeApi implements Transport {
    final List<Request> requests = new CopyOnWriteArrayList<>();
    volatile String flags = FLAGS;
    volatile int eventsStatus = 202;
    volatile boolean down;

    @Override
    public Response send(Request req) throws IOException {
      requests.add(req);
      if (down) throw new IOException("connection refused");
      if (req.getUrl().endsWith("/sdk/v1/flags")) {
        String etag = "\"" + flags.hashCode() + "\"";
        if (etag.equals(req.getHeaders().get("if-none-match"))) return new Response(304, Collections.emptyMap(), "");
        return new Response(200, Collections.singletonMap("ETag", etag), flags);
      }
      if (req.getUrl().endsWith("/sdk/v1/evaluate")) {
        Map<String, Object> body = (Map<String, Object>) Json.parse(req.getBody());
        Map<String, Object> ctx = (Map<String, Object>) body.get("context");
        String v = "pro".equals(ctx.get("plan")) ? "true" : "false";
        return new Response(
            200,
            Collections.emptyMap(),
            "{\"results\":{\"new-checkout\":{\"flagKey\":\"new-checkout\",\"value\":" + v
                + ",\"variation\":\"" + ("true".equals(v) ? "on" : "off") + "\",\"reason\":{\"kind\":\"RULE_MATCH\",\"ruleId\":\"pro\",\"inRollout\":false}}}}");
      }
      if (req.getUrl().endsWith("/sdk/v1/events")) return new Response(eventsStatus, Collections.emptyMap(), "");
      return new Response(404, Collections.emptyMap(), "");
    }

    List<Map<String, Object>> events() {
      List<Map<String, Object>> out = new ArrayList<>();
      for (Request r : requests) {
        if (r.getUrl().endsWith("/sdk/v1/events")) {
          out.addAll((List<Map<String, Object>>) ((Map<String, Object>) Json.parse(r.getBody())).get("events"));
        }
      }
      return out;
    }
  }

  static RolloutlabClient client(FakeApi api, String key) {
    RolloutlabClient c =
        RolloutlabClient.builder(key)
            .baseUrl("https://api.test/")
            .transport(api)
            .pollInterval(Duration.ZERO)
            .flushInterval(Duration.ZERO)
            .build();
    assertTrue(c.awaitReady(Duration.ofSeconds(5)));
    return c;
  }

  static final EvalContext PRO = EvalContext.builder("user-1").set("plan", "pro").build();
  static final EvalContext FREE = EvalContext.builder("user-2").set("plan", "free").build();

  @Test
  void localModeEvaluatesInProcess() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      assertEquals(Mode.LOCAL, flags.getMode());
      assertTrue(flags.isEnabled("new-checkout", PRO));
      assertFalse(flags.isEnabled("new-checkout", FREE));
      EvalResult<Object> d = flags.detail("new-checkout", false, PRO);
      assertEquals("on", d.getVariation());
      assertEquals(EvalReason.Kind.RULE_MATCH, d.getReason().getKind());
      assertEquals("pro", d.getReason().getRuleId());
      assertEquals(3L, d.getVersion());
      assertEquals(9L, ((Map<String, Object>) flags.jsonVariation("limits", new HashMap<String, Object>(), PRO)).get("max"));
      assertEquals(3.0, flags.numberVariation("rate", 0, PRO));
      assertEquals(3L, flags.longVariation("rate", 0, PRO));
      String layout = flags.stringVariation("layout", "classic", PRO);
      assertTrue(layout.equals("classic") || layout.equals("one-page"));
      assertEquals(layout, flags.stringVariation("layout", "classic", PRO), "bucketing is stable");

      Map<String, String> req = api.requests.get(0).getHeaders();
      assertEquals("https://api.test/sdk/v1/flags", api.requests.get(0).getUrl());
      assertEquals("rl_srv_test", req.get("x-rolloutlab-key"));
      assertEquals("rolloutlab-java/" + RolloutlabClient.VERSION, req.get("user-agent"));
    }
  }

  @Test
  void plainMapsWorkAsContexts() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      Map<String, Object> ctx = new HashMap<>();
      ctx.put("key", "u");
      ctx.put("plan", "pro");
      assertTrue(flags.isEnabled("new-checkout", ctx));
    }
  }

  @Test
  void readsNeverThrowAndReturnFallbacks() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      assertEquals("x", flags.stringVariation("missing", "x", PRO));
      assertEquals(
          EvalReason.ErrorKind.FLAG_NOT_FOUND, flags.detail("missing", "x", PRO).getReason().getErrorKind());
      // wrong type: a boolean flag read as a string
      EvalResult<Object> d = flags.detail("new-checkout", "nope", PRO);
      assertEquals("nope", d.getValue());
      assertEquals(EvalReason.ErrorKind.WRONG_TYPE, d.getReason().getErrorKind());
      assertEquals("fallback", flags.stringVariation("new-checkout", "fallback", PRO));
      assertEquals(7.0, flags.numberVariation("layout", 7, PRO));
      List<Object> fb = Arrays.asList(1, 2);
      assertEquals(fb, flags.jsonVariation("limits", fb, PRO), "object served, list wanted");
      // no context in local mode
      assertFalse(flags.isEnabled("new-checkout"));
    }
  }

  @Test
  void networkErrorsGoToTheHandlerAndBootstrapIsServed() {
    FakeApi api = new FakeApi();
    api.down = true;
    List<Throwable> errors = new CopyOnWriteArrayList<>();
    Map<String, Object> boot = new HashMap<>();
    boot.put("new-checkout", true);
    try (RolloutlabClient flags =
        RolloutlabClient.builder("rl_srv_test")
            .transport(api)
            .pollInterval(Duration.ZERO)
            .flushInterval(Duration.ZERO)
            .bootstrap(boot)
            .onError(errors::add)
            .build()) {
      assertTrue(flags.awaitReady(Duration.ofSeconds(5)));
      assertEquals(1, errors.size());
      assertTrue(errors.get(0) instanceof RolloutlabException);
      assertTrue(flags.isEnabled("new-checkout", FREE), "bootstrap value");
      assertThrows(RolloutlabException.class, flags::refresh);
    }
  }

  @Test
  void refreshUsesEtagsAndReportsChangedKeys() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      List<List<String>> changes = new CopyOnWriteArrayList<>();
      Runnable off = flags.onChange(changes::add);
      flags.refresh();
      assertEquals(Collections.emptyList(), changes, "304: nothing changed");
      assertEquals(api.requests.get(0).getHeaders().get("if-none-match"), null);
      assertTrue(api.requests.get(1).getHeaders().containsKey("if-none-match"));

      api.flags = FLAGS.replace("\"version\":3", "\"version\":4").replace("\"values\":[\"pro\"]", "\"values\":[\"free\"]");
      flags.refresh();
      assertEquals(Collections.singletonList(Collections.singletonList("new-checkout")), changes);
      assertTrue(flags.isEnabled("new-checkout", FREE));
      off.run();
      api.flags = FLAGS;
      flags.refresh();
      assertEquals(1, changes.size(), "listener removed");
    }
  }

  @Test
  void sendsExposuresSummariesAndTrackEvents() {
    FakeApi api = new FakeApi();
    RolloutlabClient flags = client(api, "rl_srv_test");
    for (int i = 0; i < 3; i++) flags.isEnabled("new-checkout", PRO);
    flags.stringVariation("layout", "classic", PRO);
    flags.track("checkout.completed", 49, PRO);
    flags.close();
    flags.close(); // idempotent

    List<Map<String, Object>> events = api.events();
    List<String> types = new ArrayList<>();
    for (Map<String, Object> e : events) types.add(e.get("type") + ":" + e.get("flagKey"));
    assertTrue(types.contains("evaluation:new-checkout"), types.toString());
    assertTrue(types.contains("exposure:layout"), "rollouts send exposures: " + types);
    assertTrue(types.contains("track:null"), types.toString());
    Map<String, Object> summary = null;
    for (Map<String, Object> e : events) {
      if ("summary".equals(e.get("type")) && "new-checkout".equals(e.get("flagKey"))) summary = e;
    }
    assertEquals(3L, summary.get("value"));
    assertEquals("on", summary.get("variation"));
    long evaluations = types.stream().filter("evaluation:new-checkout"::equals).count();
    assertEquals(1, evaluations, "one exposure per flag, variation and context");
    for (Map<String, Object> e : events) {
      if ("track".equals(e.get("type"))) {
        assertEquals(49L, e.get("value"));
        assertEquals("user-1", e.get("contextKey"));
        assertTrue(((Number) e.get("ts")).longValue() > 1_700_000_000_000L);
      }
    }
    // closed: refresh is a no-op
    int n = api.requests.size();
    flags.refresh();
    assertEquals(n, api.requests.size());
  }

  @Test
  void failedFlushKeepsEvents() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      flags.track("signup", null, PRO);
      api.eventsStatus = 500;
      assertThrows(RolloutlabException.class, flags::flush);
      api.eventsStatus = 202;
      flags.flush();
      assertEquals(2, api.events().stream().filter(e -> "signup".equals(e.get("metric"))).count(), "sent twice: failed, then retried");
    }
  }

  @Test
  void remoteModeAsksTheApi() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags =
        RolloutlabClient.builder("rl_cli_test")
            .transport(api)
            .context(FREE)
            .pollInterval(Duration.ZERO)
            .flushInterval(Duration.ZERO)
            .build()) {
      assertTrue(flags.awaitReady(Duration.ofSeconds(5)));
      assertEquals(Mode.REMOTE, flags.getMode());
      assertFalse(flags.isEnabled("new-checkout"));
      AtomicInteger changes = new AtomicInteger();
      flags.onChange(k -> changes.incrementAndGet());
      flags.identify(PRO);
      assertTrue(flags.isEnabled("new-checkout"));
      assertEquals(1, changes.get());
      assertEquals(Collections.singletonMap("new-checkout", true), flags.all());
      Map<String, Object> sent = (Map<String, Object>) Json.parse(api.requests.get(api.requests.size() - 1).getBody());
      assertEquals("pro", ((Map<String, Object>) sent.get("context")).get("plan"));
      assertEquals(EvalReason.ErrorKind.FLAG_NOT_FOUND, flags.detail("other", false).getReason().getErrorKind());
    }
  }

  @Test
  void allEvaluatesEveryFlag() {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      Map<String, Object> all = flags.all(PRO);
      assertEquals(Arrays.asList("new-checkout", "layout", "limits", "rate"), new ArrayList<>(all.keySet()));
      assertEquals(true, all.get("new-checkout"));
    }
  }

  @Test
  void backgroundThreadIsADaemon() throws Exception {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags = client(api, "rl_srv_test")) {
      boolean found = false;
      for (Thread t : Thread.getAllStackTraces().keySet()) {
        if (t.getName().equals("rolloutlab-sdk")) {
          found = true;
          assertTrue(t.isDaemon());
        }
      }
      assertTrue(found);
    }
  }

  @Test
  void pollingRefreshesInTheBackground() throws Exception {
    FakeApi api = new FakeApi();
    try (RolloutlabClient flags =
        RolloutlabClient.builder("rl_srv_test").transport(api).pollInterval(Duration.ofMillis(20)).flushInterval(Duration.ZERO).build()) {
      flags.awaitReady(Duration.ofSeconds(5));
      long deadline = System.currentTimeMillis() + 5000;
      while (api.requests.size() < 3 && System.currentTimeMillis() < deadline) Thread.sleep(10);
      assertTrue(api.requests.size() >= 3);
    }
  }

  @Test
  void contextBuilderNormalizesValues() {
    EvalContext c =
        EvalContext.builder("k")
            .kind("user")
            .set("tags", new java.util.TreeSet<>(Arrays.asList("b", "a")))
            .set("ids", new int[] {1, 2})
            .set("mode", Mode.LOCAL)
            .build();
    assertEquals("k", c.getKey());
    assertEquals(Arrays.asList("a", "b"), c.get("tags"));
    assertEquals(Arrays.asList(1, 2), c.get("ids"));
    assertEquals("LOCAL", c.get("mode"));
    assertEquals("user", c.get("kind"));
    assertNull(EvalContext.from(new LinkedHashMap<>()).getKey());
  }

  @Test
  void versionMatchesThePom() {
    String v = System.getProperty("rolloutlab.projectVersion");
    if (v != null) assertEquals(v, RolloutlabClient.VERSION);
  }
}
