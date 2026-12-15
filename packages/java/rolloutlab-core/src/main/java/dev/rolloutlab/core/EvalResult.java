package dev.rolloutlab.core;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

/**
 * A flag's value for one context, with the variation and the reason. Immutable.
 *
 * @param <T> the value type: {@link Boolean}, {@link String}, {@link Number}, {@code Map<String, Object>}, {@code
 *     List<Object>} or {@code Object} when unknown
 */
public final class EvalResult<T> {
  private final String flagKey;
  private final T value;
  private final String variation;
  private final EvalReason reason;
  private final Long version;

  public EvalResult(String flagKey, T value, String variation, EvalReason reason, Long version) {
    this.flagKey = flagKey == null ? "" : flagKey;
    this.value = value;
    this.variation = variation;
    this.reason = Objects.requireNonNull(reason, "reason");
    this.version = version;
  }

  public String getFlagKey() {
    return flagKey;
  }

  /** The served value, or the fallback when the reason is an error. */
  public T getValue() {
    return value;
  }

  /** The served variation's key, or null when the fallback was returned. */
  public String getVariation() {
    return variation;
  }

  public EvalReason getReason() {
    return reason;
  }

  /** The flag config version this result came from, when known. */
  public Long getVersion() {
    return version;
  }

  /** A copy with another flag key. */
  public EvalResult<T> withFlagKey(String key) {
    return new EvalResult<>(key, value, variation, reason, version);
  }

  /** A copy with another value. */
  public <U> EvalResult<U> withValue(U newValue) {
    return new EvalResult<>(flagKey, newValue, variation, reason, version);
  }

  /** A copy with another value and reason. */
  public <U> EvalResult<U> withValue(U newValue, EvalReason newReason) {
    return new EvalResult<>(flagKey, newValue, variation, newReason, version);
  }

  /** The wire form used by {@code POST /sdk/v1/evaluate}. */
  public Map<String, Object> toMap() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("flagKey", flagKey);
    m.put("value", value);
    m.put("variation", variation);
    m.put("reason", reason.toMap());
    if (version != null) m.put("version", version);
    return m;
  }

  /** Reads the wire form. */
  public static EvalResult<Object> fromMap(String key, Map<?, ?> m) {
    Object fk = m.get("flagKey");
    Object variation = m.get("variation");
    Object reason = m.get("reason");
    Object version = m.get("version");
    return new EvalResult<>(
        fk instanceof String ? (String) fk : key,
        m.get("value"),
        variation instanceof String ? (String) variation : null,
        reason instanceof Map
            ? EvalReason.fromMap((Map<?, ?>) reason)
            : EvalReason.error(EvalReason.ErrorKind.MALFORMED_FLAG),
        version instanceof Number ? ((Number) version).longValue() : null);
  }

  @Override
  public boolean equals(Object o) {
    if (!(o instanceof EvalResult)) return false;
    EvalResult<?> r = (EvalResult<?>) o;
    return flagKey.equals(r.flagKey)
        && Objects.equals(value, r.value)
        && Objects.equals(variation, r.variation)
        && reason.equals(r.reason)
        && Objects.equals(version, r.version);
  }

  @Override
  public int hashCode() {
    return Objects.hash(flagKey, value, variation, reason, version);
  }

  @Override
  public String toString() {
    return "EvalResult" + toMap();
  }
}
