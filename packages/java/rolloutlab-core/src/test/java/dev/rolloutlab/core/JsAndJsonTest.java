package dev.rolloutlab.core;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class JsAndJsonTest {
  @Test
  void numberToStringMatchesJs() {
    assertEquals("1", Js.numberToString(1.0));
    assertEquals("-1.5", Js.numberToString(-1.5));
    assertEquals("0.1", Js.numberToString(0.1));
    assertEquals("0.30000000000000004", Js.numberToString(0.1 + 0.2));
    assertEquals("1e+21", Js.numberToString(1e21));
    assertEquals("100000000000000000000", Js.numberToString(1e20));
    assertEquals("1.5e-7", Js.numberToString(1.5e-7));
    assertEquals("0.000001", Js.numberToString(1e-6));
    assertEquals("5e-324", Js.numberToString(Double.MIN_VALUE));
    assertEquals("1.7976931348623157e+308", Js.numberToString(Double.MAX_VALUE));
    assertEquals("5.684341886080802e-14", Js.numberToString(Math.pow(2, -44)));
    assertEquals("NaN", Js.numberToString(Double.NaN));
    assertEquals("-Infinity", Js.numberToString(Double.NEGATIVE_INFINITY));
    assertEquals("0", Js.numberToString(-0.0));
  }

  @Test
  void coercions() {
    assertEquals("1,,b", Js.string(Arrays.asList(1L, null, "b")));
    assertEquals("[object Object]", Js.string(Collections.emptyMap()));
    assertEquals(255.0, Js.number(" 0xff "));
    assertEquals(0.0, Js.number(""));
    assertTrue(Double.isNaN(Js.number("12px")));
    assertEquals(5.0, Js.number(Collections.singletonList(5L)));
    assertEquals(12.0, Js.number("\u00a012\ufeff"));
    assertTrue(Js.strictEquals(1L, 1.0));
  }

  @Test
  @SuppressWarnings("unchecked")
  void jsonRoundTrip() {
    String s = "{\"a\":[1,2.5,-0.5,true,false,null,\"x\\n\\u00e9😀\"],\"b\":{\"c\":1e21,\"d\":9007199254740993}}";
    Map<String, Object> m = (Map<String, Object>) Json.parse(s);
    List<Object> a = (List<Object>) m.get("a");
    assertEquals(1L, a.get(0));
    assertEquals(2.5, a.get(1));
    assertEquals("x\né😀", a.get(6));
    assertEquals(9007199254740992.0, ((Map<String, Object>) m.get("b")).get("d"));
    assertEquals(
        "{\"a\":[1,2.5,-0.5,true,false,null,\"x\\né😀\"],\"b\":{\"c\":1e+21,\"d\":9007199254740992}}", Json.stringify(m));
    assertThrows(IllegalArgumentException.class, () -> Json.parse("{\"a\":}"));
    assertThrows(IllegalArgumentException.class, () -> Json.parse("[1,]"));
    assertThrows(IllegalArgumentException.class, () -> Json.parse("01"));
    assertEquals("\"\\u0001\"", Json.stringify("\u0001"));
  }
}
