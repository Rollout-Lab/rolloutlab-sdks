package dev.rolloutlab.core;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * Port of {@code packages/core/src/evaluate.ts}. Keep the two in step: the shared cases in {@code
 * packages/dart/test/fixtures/sdk_cases.json} are generated from core and must keep passing.
 *
 * <p>Flags are evaluated as decoded JSON (the {@code /sdk/v1/flags} payload, see {@link Json#parse}) rather than typed
 * models, so malformed configs behave exactly as they do in core instead of failing to parse.
 *
 * <p>Pure, synchronous and thread-safe. Uses no APIs that are missing on Android.
 */
public final class Evaluator {
  private Evaluator() {}

  private static final class Malformed extends RuntimeException {
    Malformed(String msg) {
      super(msg, null, false, false);
    }
  }

  private static final Pattern SEMVER = Pattern.compile("^v?(\\d+)(?:\\.(\\d+))?(?:\\.(\\d+))?");

  private static Object get(Object map, String key) {
    if (map instanceof Map && ((Map<?, ?>) map).containsKey(key)) return ((Map<?, ?>) map).get(key);
    return Js.UNDEFINED;
  }

  /** Reads an attribute from a context, following dotted paths ({@code account.plan}) when there's no exact key. */
  static Object attr(Map<String, ?> ctx, String path) {
    if (ctx.containsKey(path)) return ctx.get(path);
    Object cur = ctx;
    for (String part : path.split("\\.", -1)) {
      if (cur instanceof Map && ((Map<?, ?>) cur).containsKey(part)) {
        cur = ((Map<?, ?>) cur).get(part);
      } else if (cur instanceof List) {
        List<?> list = (List<?>) cur;
        if (part.equals("length")) {
          cur = list.size();
          continue;
        }
        int idx = arrayIndex(part);
        if (idx >= 0 && idx < list.size()) cur = list.get(idx);
        else return Js.UNDEFINED;
      } else {
        return Js.UNDEFINED;
      }
    }
    return cur;
  }

  private static int arrayIndex(String s) {
    if (s.isEmpty() || s.length() > 9) return -1;
    for (int i = 0; i < s.length(); i++) if (s.charAt(i) < '0' || s.charAt(i) > '9') return -1;
    if (s.length() > 1 && s.charAt(0) == '0') return -1;
    return Integer.parseInt(s);
  }

  private static double[] parseSemver(Object v) {
    if (!(v instanceof String)) return null;
    java.util.regex.Matcher m = SEMVER.matcher(Js.trim((String) v));
    if (!m.lookingAt()) return null;
    return new double[] {
      Double.parseDouble(m.group(1)),
      m.group(2) == null ? 0 : Double.parseDouble(m.group(2)),
      m.group(3) == null ? 0 : Double.parseDouble(m.group(3))
    };
  }

  private static double cmpSemver(double[] a, double[] b) {
    for (int i = 0; i < 3; i++) if (a[i] != b[i]) return a[i] - b[i];
    return 0;
  }

  private static boolean looseIn(Object actual, Object expected) {
    return Js.strictEquals(actual, expected) || Js.string(actual).equals(Js.string(expected));
  }

  private static boolean matchOne(Object op, Object actual, Object expected) {
    if (!(op instanceof String)) return false;
    switch ((String) op) {
      case "in":
        return looseIn(actual, expected);
      case "notIn":
        return !looseIn(actual, expected);
      case "contains":
        return actual instanceof String && ((String) actual).contains(Js.string(expected));
      case "startsWith":
        return actual instanceof String && ((String) actual).startsWith(Js.string(expected));
      case "endsWith":
        return actual instanceof String && ((String) actual).endsWith(Js.string(expected));
      case "matches":
        if (!(actual instanceof String)) return false;
        try {
          return Pattern.compile(Js.string(expected)).matcher((String) actual).find();
        } catch (PatternSyntaxException | StackOverflowError e) {
          return false;
        }
      case "lt":
        return Js.number(actual) < Js.number(expected);
      case "lte":
        return Js.number(actual) <= Js.number(expected);
      case "gt":
        return Js.number(actual) > Js.number(expected);
      case "gte":
        return Js.number(actual) >= Js.number(expected);
      case "semverEq":
      case "semverLt":
      case "semverGt":
        {
          double[] a = parseSemver(actual);
          double[] b = parseSemver(expected);
          if (a == null || b == null) return false;
          double c = cmpSemver(a, b);
          return op.equals("semverEq") ? c == 0 : op.equals("semverLt") ? c < 0 : c > 0;
        }
      case "exists":
        return !Js.isNullish(actual);
      default:
        return false;
    }
  }

  private static List<?> list(Object v) {
    if (v instanceof List) return (List<?>) v;
    throw new Malformed("expected a list");
  }

  private static Map<?, ?> map(Object v, String what) {
    if (v instanceof Map) return (Map<?, ?>) v;
    throw new Malformed(what + " must be an object");
  }

  private static List<?> asValues(Object actual) {
    return actual instanceof List ? (List<?>) actual : Collections.singletonList(actual);
  }

  /** Whether one targeting clause (decoded JSON) matches {@code ctx}. Throws on a malformed clause. */
  static boolean clauseMatches(Map<?, ?> clause, Map<String, ?> ctx) {
    Object op = clause.get("op");
    Object actual = attr(ctx, Js.string(get(clause, "attribute")));
    boolean result;
    if ("exists".equals(op)) {
      result = matchOne("exists", actual, null);
    } else if (Js.isUndefined(actual)) {
      result = "notIn".equals(op);
    } else if ("notIn".equals(op)) {
      List<?> expected = list(clause.get("values"));
      result = true;
      outer:
      for (Object a : asValues(actual)) {
        for (Object v : expected) {
          if (!matchOne("notIn", a, v)) {
            result = false;
            break outer;
          }
        }
      }
    } else {
      // arrays in context match if any element matches any value
      List<?> expected = list(clause.get("values"));
      result = false;
      outer:
      for (Object a : asValues(actual)) {
        for (Object v : expected) {
          if (matchOne(op, a, v)) {
            result = true;
            break outer;
          }
        }
      }
    }
    return Js.truthy(get(clause, "negate")) ? !result : result;
  }

  private static final class Served {
    final Object variation;
    final boolean inRollout;

    Served(Object variation, boolean inRollout) {
      this.variation = variation;
      this.inRollout = inRollout;
    }
  }

  private static Served resolveServe(Object serveObj, Map<String, ?> flag, Map<String, ?> ctx) {
    Map<?, ?> serve = map(serveObj, "serve");
    if (serve.containsKey("variation")) return new Served(serve.get("variation"), false);
    List<?> rollout = list(serve.get("rollout"));
    double total = 0;
    for (Object w : rollout) total += Js.max0(get(map(w, "rollout entry"), "weight"));
    if (total <= 0) return new Served(null, false);
    Object by = serve.get("bucketBy");
    Object bv = attr(ctx, Js.string(by == null ? "key" : by));
    String bucketValue = Js.isNullish(bv) ? Js.string(attr(ctx, "key")) : Js.string(bv);
    Object seed = serve.get("seed");
    if (seed == null) seed = flag.get("salt");
    if (seed == null) seed = flag.containsKey("key") ? flag.get("key") : Js.UNDEFINED;
    double b = Hash.bucket(Js.string(seed == null ? Js.UNDEFINED : seed), bucketValue) * total;
    double acc = 0;
    for (Object w : rollout) {
      acc += Js.max0(get(w, "weight"));
      if (b < acc) return new Served(get(w, "variation"), true);
    }
    if (rollout.isEmpty()) throw new Malformed("empty rollout");
    return new Served(get(rollout.get(rollout.size() - 1), "variation"), true);
  }

  private static Long version(Map<String, ?> flag) {
    Object v = get(flag.get("config"), "version");
    return v instanceof Number ? ((Number) v).longValue() : null;
  }

  private static String key(Map<String, ?> flag) {
    Object k = flag.get("key");
    return k instanceof String ? (String) k : "";
  }

  private static EvalResult<Object> result(
      Map<String, ?> flag, Object variationKey, EvalReason reason, Object fallback) {
    for (Object v : list(flag.get("variations"))) {
      Object vk = get(v, "key");
      if (Js.strictEquals(vk, variationKey)) {
        Object value = get(v, "value");
        // A variation with no `value` serves undefined in JS, which JSON turns into null.
        return new EvalResult<>(
            key(flag),
            Js.isUndefined(value) ? null : value,
            vk instanceof String ? (String) vk : Js.string(vk),
            reason,
            version(flag));
      }
    }
    return new EvalResult<>(
        key(flag), fallback, null, EvalReason.error(EvalReason.ErrorKind.MALFORMED_FLAG), version(flag));
  }

  /** JS {@code Object.entries} order: integer-like keys ascending first, then insertion order. */
  private static List<Map.Entry<?, ?>> entries(Map<?, ?> m) {
    List<Map.Entry<?, ?>> ints = new ArrayList<>();
    List<Map.Entry<?, ?>> rest = new ArrayList<>();
    for (Map.Entry<?, ?> e : m.entrySet()) {
      String k = String.valueOf(e.getKey());
      if (isArrayIndexKey(k)) ints.add(e);
      else rest.add(e);
    }
    ints.sort((a, b) -> Long.compare(Long.parseLong(a.getKey().toString()), Long.parseLong(b.getKey().toString())));
    ints.addAll(rest);
    return ints;
  }

  private static boolean isArrayIndexKey(String k) {
    if (k.isEmpty() || k.length() > 10) return false;
    for (int i = 0; i < k.length(); i++) if (k.charAt(i) < '0' || k.charAt(i) > '9') return false;
    if (k.length() > 1 && k.charAt(0) == '0') return false;
    return Long.parseLong(k) < 4294967295L;
  }

  private static String ruleId(Object id) {
    return Js.isNullish(id) ? null : Js.string(id);
  }

  /**
   * Evaluates one flag (a decoded {@code FlagSnapshot} from {@code /sdk/v1/flags}) for one context.
   *
   * <p>Never throws: a flag that can't be evaluated returns {@code fallback} with an {@code ERROR} / {@code
   * MALFORMED_FLAG} reason, and a null flag returns {@code FLAG_NOT_FOUND}.
   *
   * @param flag the flag as decoded JSON, or null when it doesn't exist
   * @param ctx the context: {@code key} plus any attributes, as JSON-compatible values
   * @param fallback served when the flag is missing or malformed
   */
  public static EvalResult<Object> evaluate(Map<String, ?> flag, Map<String, ?> ctx, Object fallback) {
    if (flag == null) {
      return new EvalResult<>("", fallback, null, EvalReason.error(EvalReason.ErrorKind.FLAG_NOT_FOUND), null);
    }
    try {
      Map<?, ?> cfg = map(flag.get("config"), "config");
      if (!Js.truthy(get(cfg, "enabled"))) {
        return result(flag, get(cfg, "offVariation"), EvalReason.of(EvalReason.Kind.OFF), fallback);
      }

      Object targets = cfg.get("targets");
      if (targets != null) {
        Object key = attr(ctx, "key");
        for (Map.Entry<?, ?> e : entries(map(targets, "targets"))) {
          for (Object k : list(e.getValue())) {
            if (Js.strictEquals(k, key)) {
              return result(flag, e.getKey(), EvalReason.of(EvalReason.Kind.TARGET_MATCH), fallback);
            }
          }
        }
      }

      Object rules = cfg.get("rules");
      if (rules != null) {
        for (Object ruleObj : list(rules)) {
          Map<?, ?> rule = map(ruleObj, "rule");
          boolean all = true;
          for (Object c : list(rule.get("clauses"))) {
            if (!clauseMatches(map(c, "clause"), ctx)) {
              all = false;
              break;
            }
          }
          if (all) {
            Served s = resolveServe(rule.get("serve"), flag, ctx);
            return result(
                flag,
                s.variation,
                new EvalReason(EvalReason.Kind.RULE_MATCH, ruleId(get(rule, "id")), s.inRollout, null),
                fallback);
          }
        }
      }

      Served s = resolveServe(cfg.get("fallthrough"), flag, ctx);
      return result(flag, s.variation, new EvalReason(EvalReason.Kind.FALLTHROUGH, null, s.inRollout, null), fallback);
    } catch (RuntimeException e) {
      return new EvalResult<>(key(flag), fallback, null, EvalReason.error(EvalReason.ErrorKind.MALFORMED_FLAG), null);
    }
  }

  /** Evaluates every flag in a ruleset for one context. Keys are flag keys, in ruleset order. */
  public static Map<String, EvalResult<Object>> evaluateAll(List<? extends Map<String, ?>> flags, Map<String, ?> ctx) {
    Map<String, EvalResult<Object>> out = new LinkedHashMap<>();
    for (Map<String, ?> f : flags) out.put(key(f), evaluate(f, ctx, null));
    return out;
  }
}
