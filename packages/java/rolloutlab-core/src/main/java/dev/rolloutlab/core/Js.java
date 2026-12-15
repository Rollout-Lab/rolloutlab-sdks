package dev.rolloutlab.core;

import java.math.BigInteger;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * JavaScript value semantics that evaluation depends on.
 *
 * <p>Rollout Lab's evaluation rules are defined by {@code @rolloutlab/core} (TypeScript). Operators there use JS
 * coercions such as {@code String(x)} and {@code Number(x)}, so this class reproduces them for the JSON values a
 * context or flag can hold: {@code null}, {@link Boolean}, {@link Number}, {@link String}, {@link List} and
 * {@link Map}. Every SDK must give the same answer as core.
 */
public final class Js {
  private Js() {}

  /** Marks an attribute that is absent, which JS sees as {@code undefined} (unlike an explicit {@code null}). */
  public static final Object UNDEFINED =
      new Object() {
        @Override
        public String toString() {
          return "undefined";
        }
      };

  static boolean isUndefined(Object v) {
    return v == UNDEFINED;
  }

  static boolean isNullish(Object v) {
    return v == null || v == UNDEFINED;
  }

  /** JS {@code String(value)}. */
  public static String string(Object value) {
    if (value == UNDEFINED) return "undefined";
    if (value == null) return "null";
    if (value instanceof String) return (String) value;
    if (value instanceof Boolean) return ((Boolean) value) ? "true" : "false";
    if (value instanceof Number) return numberToString(((Number) value).doubleValue());
    if (value instanceof Character) return value.toString();
    if (value instanceof List) {
      StringBuilder sb = new StringBuilder();
      boolean first = true;
      for (Object e : (List<?>) value) {
        if (!first) sb.append(',');
        first = false;
        if (!isNullish(e)) sb.append(string(e));
      }
      return sb.toString();
    }
    return "[object Object]";
  }

  /**
   * JS {@code Number.prototype.toString()}: the shortest digits that round-trip, with the fixed/exponential switch
   * at 1e21 and 1e-7 that JS uses.
   */
  public static String numberToString(double d) {
    if (Double.isNaN(d)) return "NaN";
    if (Double.isInfinite(d)) return d > 0 ? "Infinity" : "-Infinity";
    if (d == 0) return "0";
    boolean negative = d < 0;
    double a = Math.abs(d);
    // Shortest round-trip digits. Double.toString is not always shortest before Java 19, so search precisions.
    String digits = null;
    int exp = 0;
    for (int p = 1; p <= 17; p++) {
      String s = String.format(Locale.ROOT, "%." + (p - 1) + "e", a);
      if (Double.parseDouble(s) == a) {
        int e = s.indexOf('e');
        digits = s.substring(0, e).replace(".", "");
        exp = Integer.parseInt(s.substring(e + 1));
        break;
      }
    }
    if (digits == null) throw new AssertionError("no round-trip representation for " + d);
    digits = digits.replaceFirst("0+$", "");
    if (digits.isEmpty()) return "0";
    int k = digits.length();
    int n = exp + 1; // position of the decimal point relative to the start of digits
    String out;
    if (k <= n && n <= 21) {
      out = digits + repeat('0', n - k);
    } else if (0 < n && n <= 21) {
      out = digits.substring(0, n) + "." + digits.substring(n);
    } else if (-6 < n && n <= 0) {
      out = "0." + repeat('0', -n) + digits;
    } else {
      int e1 = n - 1;
      String sign = e1 < 0 ? "-" : "+";
      out =
          k == 1
              ? digits + "e" + sign + Math.abs(e1)
              : digits.charAt(0) + "." + digits.substring(1) + "e" + sign + Math.abs(e1);
    }
    return negative ? "-" + out : out;
  }

  private static String repeat(char c, int n) {
    StringBuilder sb = new StringBuilder(n);
    for (int i = 0; i < n; i++) sb.append(c);
    return sb.toString();
  }

  private static final Pattern DECIMAL =
      Pattern.compile("^[+-]?(?:Infinity|(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)$");
  private static final Pattern RADIX = Pattern.compile("^0([xXoObB])([0-9a-fA-F]+)$");

  /** JS {@code Number(value)}. */
  public static double number(Object value) {
    if (value == UNDEFINED) return Double.NaN;
    if (value == null) return 0;
    if (value instanceof Boolean) return ((Boolean) value) ? 1 : 0;
    if (value instanceof Number) return ((Number) value).doubleValue();
    if (value instanceof String) {
      String s = trim((String) value);
      if (s.isEmpty()) return 0;
      if (DECIMAL.matcher(s).matches()) {
        if (s.endsWith("Infinity")) return s.startsWith("-") ? Double.NEGATIVE_INFINITY : Double.POSITIVE_INFINITY;
        return Double.parseDouble(s);
      }
      Matcher m = RADIX.matcher(s);
      if (m.matches()) {
        char r = Character.toLowerCase(m.group(1).charAt(0));
        int radix = r == 'x' ? 16 : r == 'o' ? 8 : 2;
        try {
          return new BigInteger(m.group(2), radix).doubleValue();
        } catch (NumberFormatException e) {
          return Double.NaN;
        }
      }
      return Double.NaN;
    }
    if (value instanceof List) return number(string(value));
    return Double.NaN;
  }

  /** JS {@code String.prototype.trim()}: strips JS whitespace and line terminators. */
  public static String trim(String s) {
    int start = 0;
    int end = s.length();
    while (start < end && isJsSpace(s.charAt(start))) start++;
    while (end > start && isJsSpace(s.charAt(end - 1))) end--;
    return s.substring(start, end);
  }

  private static boolean isJsSpace(char c) {
    switch (c) {
      case '\t':
      case '\n':
      case 0x0B:
      case '\f':
      case '\r':
      case ' ':
      case 0x00A0:
      case 0x1680:
      case 0x2028:
      case 0x2029:
      case 0x202F:
      case 0x205F:
      case 0x3000:
      case 0xFEFF:
        return true;
      default:
        return c >= 0x2000 && c <= 0x200A;
    }
  }

  /** JS {@code typeof} for JSON values. */
  public static String typeOf(Object value) {
    if (value == UNDEFINED) return "undefined";
    if (value instanceof Boolean) return "boolean";
    if (value instanceof Number) return "number";
    if (value instanceof String) return "string";
    return "object";
  }

  /** JS truthiness for JSON values. */
  public static boolean truthy(Object value) {
    if (isNullish(value)) return false;
    if (value instanceof Boolean) return (Boolean) value;
    if (value instanceof Number) {
      double d = ((Number) value).doubleValue();
      return d != 0 && !Double.isNaN(d);
    }
    if (value instanceof String) return !((String) value).isEmpty();
    return true;
  }

  /** JS {@code ===} for JSON values (objects and arrays compare by identity). */
  public static boolean strictEquals(Object a, Object b) {
    if (a instanceof Number && b instanceof Number) {
      return ((Number) a).doubleValue() == ((Number) b).doubleValue();
    }
    if (isNullish(a) || isNullish(b)) return a == b;
    if ((a instanceof String && b instanceof String) || (a instanceof Boolean && b instanceof Boolean)) {
      return a.equals(b);
    }
    return a == b;
  }

  /** JS {@code Math.max(0, x)} with {@code Number} coercion (NaN stays NaN). */
  static double max0(Object x) {
    double n = number(x);
    if (Double.isNaN(n)) return n;
    return n > 0 ? n : 0;
  }
}
