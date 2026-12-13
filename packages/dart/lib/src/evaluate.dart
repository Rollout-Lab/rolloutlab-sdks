// Port of packages/core/src/evaluate.ts. Keep the two in step: the shared cases in
// test/fixtures/sdk_cases.json are generated from core and must keep passing.
//
// Flags are evaluated as decoded JSON (the `/sdk/v1/flags` payload) rather than typed models,
// so malformed configs behave exactly as they do in core instead of failing to parse.

import 'hash.dart';
import 'js.dart';
import 'types.dart';

Object? _get(Object? map, String key) => map is Map && map.containsKey(key) ? map[key] : missing;

Object? _attr(EvalContext ctx, String path) {
  if (ctx.containsKey(path)) return ctx[path];
  // dotted paths: "account.plan"
  Object? cur = ctx;
  for (final part in path.split('.')) {
    if (cur is Map && cur.containsKey(part)) {
      cur = cur[part];
    } else if (cur is List) {
      final i = int.tryParse(part);
      if (part == 'length') {
        cur = cur.length;
      } else if (i != null && i >= 0 && '$i' == part && i < cur.length) {
        cur = cur[i];
      } else {
        return missing;
      }
    } else {
      return missing;
    }
  }
  return cur;
}

final _semver = RegExp(r'^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?');

List<double>? _parseSemver(Object? v) {
  if (v is! String) return null;
  final m = _semver.firstMatch(v.trim());
  if (m == null) return null;
  return [double.parse(m[1]!), double.parse(m[2] ?? '0'), double.parse(m[3] ?? '0')];
}

double _cmpSemver(List<double> a, List<double> b) {
  for (var i = 0; i < 3; i++) {
    if (a[i] != b[i]) return a[i] - b[i];
  }
  return 0;
}

bool _looseIn(Object? actual, Object? expected) =>
    jsStrictEquals(actual, expected) || jsString(actual) == jsString(expected);

bool _matchOne(Object? op, Object? actual, Object? expected) {
  switch (op) {
    case 'in':
      return _looseIn(actual, expected);
    case 'notIn':
      return !_looseIn(actual, expected);
    case 'contains':
      return actual is String && actual.contains(jsString(expected));
    case 'startsWith':
      return actual is String && actual.startsWith(jsString(expected));
    case 'endsWith':
      return actual is String && actual.endsWith(jsString(expected));
    case 'matches':
      if (actual is! String) return false;
      try {
        return RegExp(jsString(expected)).hasMatch(actual);
      } catch (_) {
        return false;
      }
    case 'lt':
      return jsNumber(actual) < jsNumber(expected);
    case 'lte':
      return jsNumber(actual) <= jsNumber(expected);
    case 'gt':
      return jsNumber(actual) > jsNumber(expected);
    case 'gte':
      return jsNumber(actual) >= jsNumber(expected);
    case 'semverEq':
    case 'semverLt':
    case 'semverGt':
      final a = _parseSemver(actual);
      final b = _parseSemver(expected);
      if (a == null || b == null) return false;
      final c = _cmpSemver(a, b);
      return op == 'semverEq' ? c == 0 : (op == 'semverLt' ? c < 0 : c > 0);
    case 'exists':
      return actual != null && !identical(actual, missing);
    default:
      return false;
  }
}

List<Object?> _list(Object? v) {
  if (v is List) return v;
  throw const FormatException('expected a list');
}

/// Whether one targeting clause matches [ctx].
bool clauseMatches(Map<Object?, Object?> clause, EvalContext ctx) {
  final op = clause['op'];
  final actual = _attr(ctx, jsString(_get(clause, 'attribute')));
  bool result;
  if (op == 'exists') {
    result = _matchOne('exists', actual, null);
  } else if (identical(actual, missing)) {
    result = op == 'notIn';
  } else if (op == 'notIn') {
    final values = actual is List ? actual : [actual];
    final expected = _list(clause['values']);
    result = values.every((a) => expected.every((v) => _matchOne('notIn', a, v)));
  } else {
    // arrays in context match if any element matches any value
    final values = actual is List ? actual : [actual];
    final expected = _list(clause['values']);
    result = values.any((a) => expected.any((v) => _matchOne(op, a, v)));
  }
  return jsTruthy(_get(clause, 'negate')) ? !result : result;
}

({Object? variation, bool inRollout}) _resolveServe(Object? serve, Map<Object?, Object?> flag, EvalContext ctx) {
  if (serve is! Map) throw const FormatException('serve must be an object');
  if (serve.containsKey('variation')) return (variation: serve['variation'], inRollout: false);
  final rollout = _list(serve['rollout']).map((w) => w as Map).toList();
  var total = 0.0;
  for (final w in rollout) {
    total += jsMax0(_get(w, 'weight'));
  }
  if (total <= 0) return (variation: null, inRollout: false);
  final by = serve['bucketBy'] ?? 'key';
  final bv = _attr(ctx, jsString(by));
  final bucketValue = bv == null || identical(bv, missing) ? jsString(_attr(ctx, 'key')) : jsString(bv);
  final seed = serve['seed'] ?? flag['salt'] ?? flag['key'];
  final b = bucket(jsString(seed ?? missing), bucketValue) * total;
  var acc = 0.0;
  for (final w in rollout) {
    acc += jsMax0(_get(w, 'weight'));
    if (b < acc) return (variation: _get(w, 'variation'), inRollout: true);
  }
  if (rollout.isEmpty) throw const FormatException('empty rollout');
  return (variation: _get(rollout.last, 'variation'), inRollout: true);
}

int? _version(Map<Object?, Object?> flag) {
  final v = _get(flag['config'], 'version');
  return v is num ? v.toInt() : null;
}

String _key(Map<Object?, Object?> flag) => jsString(_get(flag, 'key'));

EvalResult _result(Map<Object?, Object?> flag, Object? variationKey, EvalReason reason, Object? fallback) {
  for (final v in _list(flag['variations'])) {
    final vk = _get(v, 'key');
    if (jsStrictEquals(vk, variationKey)) {
      return EvalResult(
        flagKey: _key(flag),
        value: _value(v),
        variation: vk is String ? vk : jsString(vk),
        reason: reason,
        version: _version(flag),
      );
    }
  }
  return EvalResult(
    flagKey: _key(flag),
    value: fallback,
    variation: null,
    reason: const EvalReason.error(EvalErrorKind.malformedFlag),
    version: _version(flag),
  );
}

// A variation with no `value` property serves undefined in JS, which JSON turns into null.
Object? _value(Object? v) {
  final value = _get(v, 'value');
  return identical(value, missing) ? null : value;
}

/// JS `Object.entries` order: integer-like keys ascending first, then insertion order.
List<MapEntry<Object?, Object?>> _entries(Map<Object?, Object?> m) {
  final ints = <MapEntry<Object?, Object?>>[];
  final rest = <MapEntry<Object?, Object?>>[];
  for (final e in m.entries) {
    final k = e.key.toString();
    final i = int.tryParse(k);
    if (i != null && i >= 0 && i < 4294967295 && '$i' == k) {
      ints.add(e);
    } else {
      rest.add(e);
    }
  }
  ints.sort((a, b) => int.parse(a.key.toString()).compareTo(int.parse(b.key.toString())));
  return [...ints, ...rest];
}

String? _ruleId(Object? id) => id == null || identical(id, missing) ? null : jsString(id);

/// Evaluate one flag (a decoded `FlagSnapshot` from `/sdk/v1/flags`) for one context.
///
/// Pure and synchronous. Never throws: a flag that can't be evaluated returns [fallback]
/// with an `ERROR` / `MALFORMED_FLAG` reason.
EvalResult evaluate(Map<String, Object?>? flag, EvalContext ctx, [Object? fallback]) {
  if (flag == null) {
    return EvalResult(
      flagKey: '',
      value: fallback,
      variation: null,
      reason: const EvalReason.error(EvalErrorKind.flagNotFound),
    );
  }
  try {
    final cfg = flag['config'];
    if (cfg is! Map) throw const FormatException('missing config');
    if (!jsTruthy(_get(cfg, 'enabled'))) {
      return _result(flag, _get(cfg, 'offVariation'), const EvalReason(EvalReasonKind.off), fallback);
    }

    final targets = cfg['targets'];
    if (targets != null) {
      if (targets is! Map) throw const FormatException('targets must be an object');
      final key = _attr(ctx, 'key');
      for (final e in _entries(targets)) {
        if (_list(e.value).any((k) => jsStrictEquals(k, key))) {
          return _result(flag, e.key, const EvalReason(EvalReasonKind.targetMatch), fallback);
        }
      }
    }

    final rules = cfg['rules'];
    if (rules != null) {
      for (final rule in _list(rules)) {
        if (rule is! Map) throw const FormatException('rule must be an object');
        if (_list(rule['clauses']).every((c) => clauseMatches(c as Map, ctx))) {
          final s = _resolveServe(rule['serve'], flag, ctx);
          return _result(
            flag,
            s.variation,
            EvalReason(EvalReasonKind.ruleMatch, ruleId: _ruleId(_get(rule, 'id')), inRollout: s.inRollout),
            fallback,
          );
        }
      }
    }

    final s = _resolveServe(cfg['fallthrough'], flag, ctx);
    return _result(flag, s.variation, EvalReason(EvalReasonKind.fallthrough, inRollout: s.inRollout), fallback);
  } catch (_) {
    return EvalResult(
      flagKey: flag['key'] is String ? flag['key'] as String : '',
      value: fallback,
      variation: null,
      reason: const EvalReason.error(EvalErrorKind.malformedFlag),
    );
  }
}
