/// The thing being evaluated: a user, device, account or request.
///
/// `key` is required and is what percentage rollouts bucket on by default. Any other
/// attribute (`plan`, `country`, `appVersion`, nested maps for dotted paths) can be used
/// in targeting rules. Values must be JSON-compatible.
///
/// ```dart
/// final ctx = {'key': user.id, 'plan': 'pro', 'account': {'id': 'acct-221'}};
/// ```
typedef EvalContext = Map<String, Object?>;

/// Why a flag returned the value it did.
enum EvalReasonKind {
  off('OFF'),
  targetMatch('TARGET_MATCH'),
  ruleMatch('RULE_MATCH'),
  fallthrough('FALLTHROUGH'),
  error('ERROR');

  const EvalReasonKind(this.wire);

  /// The name used on the wire and in other SDKs, e.g. `RULE_MATCH`.
  final String wire;

  static EvalReasonKind parse(Object? s) => values.firstWhere((k) => k.wire == s, orElse: () => EvalReasonKind.error);
}

/// What went wrong when [EvalReason.kind] is [EvalReasonKind.error].
enum EvalErrorKind {
  flagNotFound('FLAG_NOT_FOUND'),
  malformedFlag('MALFORMED_FLAG'),
  wrongType('WRONG_TYPE');

  const EvalErrorKind(this.wire);
  final String wire;

  static EvalErrorKind? parse(Object? s) {
    for (final k in values) {
      if (k.wire == s) return k;
    }
    return null;
  }
}

/// The reason part of an [EvalResult].
class EvalReason {
  const EvalReason(this.kind, {this.ruleId, this.inRollout, this.errorKind});

  const EvalReason.error(EvalErrorKind this.errorKind)
      : kind = EvalReasonKind.error,
        ruleId = null,
        inRollout = null;

  final EvalReasonKind kind;

  /// The matching rule's id, for [EvalReasonKind.ruleMatch].
  final String? ruleId;

  /// True when the value came from a percentage rollout (eligible for experiments).
  final bool? inRollout;

  final EvalErrorKind? errorKind;

  factory EvalReason.fromJson(Map<String, Object?> json) => EvalReason(
        EvalReasonKind.parse(json['kind']),
        ruleId: json['ruleId'] as String?,
        inRollout: json['inRollout'] as bool?,
        errorKind: EvalErrorKind.parse(json['errorKind']),
      );

  Map<String, Object?> toJson() => {
        'kind': kind.wire,
        if (ruleId != null) 'ruleId': ruleId,
        if (inRollout != null) 'inRollout': inRollout,
        if (errorKind != null) 'errorKind': errorKind!.wire,
      };

  @override
  String toString() => 'EvalReason(${toJson()})';
}

/// A flag's value for one context, with the variation and the reason.
class EvalResult {
  const EvalResult({
    required this.flagKey,
    required this.value,
    required this.variation,
    required this.reason,
    this.version,
  });

  final String flagKey;

  /// The served value: `bool`, `String`, `num`, `null`, `Map<String, Object?>` or `List<Object?>`.
  final Object? value;

  /// The served variation's key, or null when the fallback was returned.
  final String? variation;

  final EvalReason reason;

  /// The flag config version this result came from, when known.
  final int? version;

  EvalResult copyWith({String? flagKey, Object? value = _keep, EvalReason? reason}) => EvalResult(
        flagKey: flagKey ?? this.flagKey,
        value: identical(value, _keep) ? this.value : value,
        variation: variation,
        reason: reason ?? this.reason,
        version: version,
      );

  factory EvalResult.fromJson(String key, Map<String, Object?> json) => EvalResult(
        flagKey: (json['flagKey'] as String?) ?? key,
        value: json['value'],
        variation: json['variation'] as String?,
        reason: json['reason'] is Map
            ? EvalReason.fromJson((json['reason'] as Map).cast<String, Object?>())
            : const EvalReason.error(EvalErrorKind.malformedFlag),
        version: (json['version'] as num?)?.toInt(),
      );

  Map<String, Object?> toJson() => {
        'flagKey': flagKey,
        'value': value,
        'variation': variation,
        'reason': reason.toJson(),
        if (version != null) 'version': version,
      };

  @override
  String toString() => 'EvalResult(${toJson()})';
}

const Object _keep = Object();
