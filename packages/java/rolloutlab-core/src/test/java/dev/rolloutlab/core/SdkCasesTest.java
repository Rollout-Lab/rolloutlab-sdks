package dev.rolloutlab.core;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/**
 * Runs the cross-language cases generated from {@code @rolloutlab/core} ({@code packages/core/test/sdk-cases.ts}).
 * Every SDK runs the same file, so they all bucket and evaluate the same way.
 */
@SuppressWarnings("unchecked")
class SdkCasesTest {
  static Map<String, Object> cases() throws IOException {
    String path = System.getProperty("rolloutlab.sdkCases", "../../dart/test/fixtures/sdk_cases.json");
    Path p = Paths.get(path);
    return (Map<String, Object>) Json.parse(new String(Files.readAllBytes(p), StandardCharsets.UTF_8));
  }

  @Test
  void suiteVersion() throws IOException {
    assertEquals(1L, cases().get("version"));
  }

  @TestFactory
  Stream<DynamicTest> hash32() throws IOException {
    List<DynamicTest> tests = new ArrayList<>();
    for (Object o : (List<Object>) cases().get("hash")) {
      Map<String, Object> c = (Map<String, Object>) o;
      String input = (String) c.get("input");
      String name = input.length() > 40 ? input.substring(0, 40) + "…" : input;
      tests.add(
          DynamicTest.dynamicTest(
              Json.stringify(name),
              () -> assertEquals(((Number) c.get("hash32")).longValue(), Hash.hash32(input))));
    }
    return tests.stream();
  }

  @TestFactory
  Stream<DynamicTest> bucket() throws IOException {
    List<DynamicTest> tests = new ArrayList<>();
    for (Object o : (List<Object>) cases().get("bucket")) {
      Map<String, Object> c = (Map<String, Object>) o;
      tests.add(
          DynamicTest.dynamicTest(
              c.get("seed") + " / " + c.get("value"),
              () ->
                  assertEquals(
                      ((Number) c.get("bucket")).doubleValue(),
                      Hash.bucket((String) c.get("seed"), (String) c.get("value")))));
    }
    return tests.stream();
  }

  @TestFactory
  Stream<DynamicTest> evaluate() throws IOException {
    List<DynamicTest> tests = new ArrayList<>();
    for (Object o : (List<Object>) cases().get("evaluations")) {
      Map<String, Object> c = (Map<String, Object>) o;
      tests.add(
          DynamicTest.dynamicTest(
              (String) c.get("name"),
              () -> {
                EvalResult<Object> r =
                    Evaluator.evaluate(
                        (Map<String, Object>) c.get("flag"),
                        (Map<String, Object>) c.get("context"),
                        c.get("fallback"));
                Map<String, Object> actual = new LinkedHashMap<>();
                actual.put("value", r.getValue());
                actual.put("variation", r.getVariation());
                actual.put("reason", r.getReason().toMap());
                // Compare as JSON so 1 and 1.0 (both JS numbers) are equal.
                assertEquals(
                    Json.stringify(normalize(c.get("expected"))), Json.stringify(normalize(actual)));
              }));
    }
    return tests.stream();
  }

  /** Sorts object keys and writes every number as a double, so the comparison ignores key order and int/double. */
  static Object normalize(Object v) {
    if (v instanceof Map) {
      Map<String, Object> out = new java.util.TreeMap<>();
      for (Map.Entry<?, ?> e : ((Map<?, ?>) v).entrySet()) out.put(e.getKey().toString(), normalize(e.getValue()));
      return out;
    }
    if (v instanceof List) {
      List<Object> out = new ArrayList<>();
      for (Object e : (List<?>) v) out.add(normalize(e));
      return out;
    }
    if (v instanceof Number) return ((Number) v).doubleValue();
    return v;
  }
}
