package dev.rolloutlab;

import dev.rolloutlab.core.Js;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * The thing a flag is evaluated for: a user, device, account or request. Immutable and thread-safe.
 *
 * <p>{@code key} is required and is what percentage rollouts bucket on by default. Any other attribute ({@code plan},
 * {@code country}, {@code appVersion}, nested maps for dotted paths such as {@code account.plan}) can be used in
 * targeting rules. Values are JSON-like: strings, numbers, booleans, null, lists and maps.
 *
 * <pre>{@code
 * EvalContext user = EvalContext.builder(user.getId())
 *     .set("plan", "pro")
 *     .set("country", "DE")
 *     .set("account", Map.of("id", "acct-221"))
 *     .build();
 * }</pre>
 *
 * <p>Every method that takes a context also accepts any {@code Map<String, ?>}; this class is a convenience.
 */
public final class EvalContext extends AbstractMap<String, @Nullable Object> {
  private final Map<String, @Nullable Object> attributes;

  private EvalContext(Map<String, @Nullable Object> attributes) {
    this.attributes = Collections.unmodifiableMap(attributes);
  }

  /** A context with only a key. */
  public static EvalContext of(String key) {
    return builder(key).build();
  }

  /** Starts a context with the given key. */
  public static Builder builder(String key) {
    return new Builder(Objects.requireNonNull(key, "key"));
  }

  /**
   * Copies a map into a context. Sets and arrays become lists and enums become their names, so they match the way
   * the other SDKs see them. The map should have a {@code key}.
   */
  public static EvalContext from(Map<String, ?> map) {
    if (map instanceof EvalContext) return (EvalContext) map;
    Map<String, @Nullable Object> m = new LinkedHashMap<>();
    for (Map.Entry<String, ?> e : map.entrySet()) m.put(e.getKey(), normalize(e.getValue()));
    return new EvalContext(m);
  }

  /** The context key, or null if the map it came from had none. */
  public @Nullable String getKey() {
    Object k = attributes.get("key");
    return k == null ? null : Js.string(k);
  }

  @Override
  public Set<Entry<String, @Nullable Object>> entrySet() {
    return attributes.entrySet();
  }

  @Override
  public boolean containsKey(Object key) {
    return attributes.containsKey(key);
  }

  @Override
  public @Nullable Object get(Object key) {
    return attributes.get(key);
  }

  static @Nullable Object normalize(@Nullable Object v) {
    if (v == null || v instanceof String || v instanceof Boolean || v instanceof Number) return v;
    if (v instanceof Character) return v.toString();
    if (v instanceof Enum) return ((Enum<?>) v).name();
    if (v instanceof Map) {
      Map<String, @Nullable Object> m = new LinkedHashMap<>();
      for (Map.Entry<?, ?> e : ((Map<?, ?>) v).entrySet()) m.put(String.valueOf(e.getKey()), normalize(e.getValue()));
      return Collections.unmodifiableMap(m);
    }
    if (v instanceof Collection) {
      List<@Nullable Object> l = new ArrayList<>();
      for (Object e : (Collection<?>) v) l.add(normalize(e));
      return Collections.unmodifiableList(l);
    }
    if (v instanceof Object[]) {
      List<@Nullable Object> l = new ArrayList<>();
      for (Object e : (Object[]) v) l.add(normalize(e));
      return Collections.unmodifiableList(l);
    }
    if (v.getClass().isArray()) {
      int n = java.lang.reflect.Array.getLength(v);
      List<@Nullable Object> l = new ArrayList<>(n);
      for (int i = 0; i < n; i++) l.add(normalize(java.lang.reflect.Array.get(v, i)));
      return Collections.unmodifiableList(l);
    }
    return v.toString();
  }

  /** Builds an {@link EvalContext}. */
  public static final class Builder {
    private final Map<String, @Nullable Object> attributes = new LinkedHashMap<>();

    private Builder(String key) {
      attributes.put("key", key);
    }

    /** Sets an attribute. Lists, sets, arrays and maps can be used by targeting rules too. */
    public Builder set(String name, @Nullable Object value) {
      attributes.put(Objects.requireNonNull(name, "name"), normalize(value));
      return this;
    }

    /** Sets the context kind, e.g. {@code "user"}, {@code "account"} or {@code "device"}. */
    public Builder kind(String kind) {
      return set("kind", kind);
    }

    public EvalContext build() {
      return new EvalContext(new LinkedHashMap<>(attributes));
    }
  }
}
