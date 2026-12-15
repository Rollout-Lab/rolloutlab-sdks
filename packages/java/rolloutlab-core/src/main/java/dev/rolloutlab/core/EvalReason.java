package dev.rolloutlab.core;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

/** Why a flag returned the value it did. Immutable. */
public final class EvalReason {
  /** The kind of reason. {@link #wire()} is the name used on the wire and in every other SDK. */
  public enum Kind {
    OFF,
    TARGET_MATCH,
    RULE_MATCH,
    FALLTHROUGH,
    ERROR;

    /** The name used on the wire, e.g. {@code RULE_MATCH}. */
    public String wire() {
      return name();
    }

    static Kind parse(Object s) {
      for (Kind k : values()) if (k.name().equals(s)) return k;
      return ERROR;
    }
  }

  /** What went wrong when the kind is {@link Kind#ERROR}. */
  public enum ErrorKind {
    FLAG_NOT_FOUND,
    MALFORMED_FLAG,
    WRONG_TYPE;

    static ErrorKind parse(Object s) {
      for (ErrorKind k : values()) if (k.name().equals(s)) return k;
      return null;
    }
  }

  private final Kind kind;
  private final String ruleId;
  private final Boolean inRollout;
  private final ErrorKind errorKind;

  /** Creates a reason. {@code ruleId}, {@code inRollout} and {@code errorKind} may be null. */
  public EvalReason(Kind kind, String ruleId, Boolean inRollout, ErrorKind errorKind) {
    this.kind = Objects.requireNonNull(kind, "kind");
    this.ruleId = ruleId;
    this.inRollout = inRollout;
    this.errorKind = errorKind;
  }

  public static EvalReason of(Kind kind) {
    return new EvalReason(kind, null, null, null);
  }

  public static EvalReason error(ErrorKind errorKind) {
    return new EvalReason(Kind.ERROR, null, null, errorKind);
  }

  public Kind getKind() {
    return kind;
  }

  /** The matching rule's id, for {@link Kind#RULE_MATCH}; otherwise null. */
  public String getRuleId() {
    return ruleId;
  }

  /** True when the value came from a percentage rollout (eligible for experiments). Null when not applicable. */
  public Boolean getInRollout() {
    return inRollout;
  }

  /** True when the value came from a percentage rollout. */
  public boolean isInRollout() {
    return Boolean.TRUE.equals(inRollout);
  }

  /** Set when the kind is {@link Kind#ERROR}; otherwise null. */
  public ErrorKind getErrorKind() {
    return errorKind;
  }

  /** The wire form: {@code {"kind":"RULE_MATCH","ruleId":"paid","inRollout":false}}. */
  public Map<String, Object> toMap() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("kind", kind.wire());
    if (ruleId != null) m.put("ruleId", ruleId);
    if (inRollout != null) m.put("inRollout", inRollout);
    if (errorKind != null) m.put("errorKind", errorKind.name());
    return m;
  }

  /** Reads the wire form. Unknown kinds become {@link Kind#ERROR}. */
  public static EvalReason fromMap(Map<?, ?> m) {
    Object rule = m.get("ruleId");
    Object inRollout = m.get("inRollout");
    return new EvalReason(
        Kind.parse(m.get("kind")),
        rule == null ? null : Js.string(rule),
        inRollout instanceof Boolean ? (Boolean) inRollout : null,
        ErrorKind.parse(m.get("errorKind")));
  }

  @Override
  public boolean equals(Object o) {
    if (!(o instanceof EvalReason)) return false;
    EvalReason r = (EvalReason) o;
    return kind == r.kind
        && Objects.equals(ruleId, r.ruleId)
        && Objects.equals(inRollout, r.inRollout)
        && errorKind == r.errorKind;
  }

  @Override
  public int hashCode() {
    return Objects.hash(kind, ruleId, inRollout, errorKind);
  }

  @Override
  public String toString() {
    return "EvalReason" + toMap();
  }
}
