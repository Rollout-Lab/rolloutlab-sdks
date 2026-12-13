// JavaScript value semantics that evaluation depends on.
//
// Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Operators there
// use JS coercions such as `String(x)` and `Number(x)`, so this file reproduces them for the
// JSON values a context or flag can hold. Every SDK must give the same answer as core.

/// Marks an attribute that is absent, which JS sees as `undefined` (unlike an explicit `null`).
const Object missing = _Missing();

class _Missing {
  const _Missing();
  @override
  String toString() => 'undefined';
}

/// JS `String(value)`.
String jsString(Object? value) {
  if (identical(value, missing)) return 'undefined';
  if (value == null) return 'null';
  if (value is String) return value;
  if (value is bool) return value ? 'true' : 'false';
  if (value is int) return value.toString();
  if (value is double) return jsNumberToString(value);
  if (value is List) {
    return value.map((e) => e == null || identical(e, missing) ? '' : jsString(e)).join(',');
  }
  return '[object Object]';
}

/// JS `Number.prototype.toString()` for doubles: shortest round-trip digits, with the
/// fixed/exponential switch at 1e21 and 1e-7 that JS uses.
String jsNumberToString(double d) {
  if (d.isNaN) return 'NaN';
  if (d.isInfinite) return d > 0 ? 'Infinity' : '-Infinity';
  if (d == 0) return '0';
  final negative = d < 0;
  // Dart's toString yields the shortest digits that round-trip, like JS; only the layout differs.
  var s = d.abs().toString();
  var exp = 0;
  final e = s.indexOf('e');
  if (e >= 0) {
    exp = int.parse(s.substring(e + 1));
    s = s.substring(0, e);
  }
  final dot = s.indexOf('.');
  var intPart = dot >= 0 ? s.substring(0, dot) : s;
  var frac = dot >= 0 ? s.substring(dot + 1) : '';
  if (frac == '0') frac = '';
  var digits = intPart + frac;
  // n = position of the decimal point relative to the start of `digits`
  var n = intPart.length + exp;
  final lead = digits.length - digits.replaceFirst(RegExp(r'^0+'), '').length;
  digits = digits.substring(lead);
  n -= lead;
  digits = digits.replaceFirst(RegExp(r'0+$'), '');
  if (digits.isEmpty) return '0';
  final k = digits.length;
  String out;
  if (k <= n && n <= 21) {
    out = digits + '0' * (n - k);
  } else if (0 < n && n <= 21) {
    out = '${digits.substring(0, n)}.${digits.substring(n)}';
  } else if (-6 < n && n <= 0) {
    out = '0.${'0' * -n}$digits';
  } else {
    final e1 = n - 1;
    final sign = e1 < 0 ? '-' : '+';
    out = k == 1 ? '${digits}e$sign${e1.abs()}' : '${digits[0]}.${digits.substring(1)}e$sign${e1.abs()}';
  }
  return negative ? '-$out' : out;
}

final _decimal = RegExp(r'^[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$');
final _radix = RegExp(r'^0([xXoObB])([0-9a-fA-F]+)$');

/// JS `Number(value)`.
double jsNumber(Object? value) {
  if (identical(value, missing)) return double.nan;
  if (value == null) return 0;
  if (value is bool) return value ? 1 : 0;
  if (value is num) return value.toDouble();
  if (value is String) {
    final s = value.trim();
    if (s.isEmpty) return 0;
    if (_decimal.hasMatch(s)) {
      if (s.endsWith('Infinity')) return s.startsWith('-') ? double.negativeInfinity : double.infinity;
      return double.parse(s);
    }
    final m = _radix.firstMatch(s);
    if (m != null) {
      final radix = switch (m[1]!.toLowerCase()) { 'x' => 16, 'o' => 8, _ => 2 };
      final n = BigInt.tryParse(m[2]!, radix: radix);
      return n == null ? double.nan : n.toDouble();
    }
    return double.nan;
  }
  if (value is List) return jsNumber(jsString(value));
  return double.nan;
}

/// JS `typeof` for JSON values.
String jsTypeof(Object? value) {
  if (identical(value, missing)) return 'undefined';
  if (value is bool) return 'boolean';
  if (value is num) return 'number';
  if (value is String) return 'string';
  return 'object';
}

/// JS truthiness for JSON values.
bool jsTruthy(Object? value) {
  if (value == null || identical(value, missing)) return false;
  if (value is bool) return value;
  if (value is num) return value != 0 && !value.isNaN;
  if (value is String) return value.isNotEmpty;
  return true;
}

/// JS `===` for JSON values (objects and arrays compare by identity).
bool jsStrictEquals(Object? a, Object? b) {
  if (a is num && b is num) return a == b;
  if (a == null || b == null || identical(a, missing) || identical(b, missing)) return identical(a, b);
  if ((a is String && b is String) || (a is bool && b is bool)) return a == b;
  return identical(a, b);
}

/// JS `Math.max(0, x)` with `Number` coercion (NaN stays NaN).
double jsMax0(Object? x) {
  final n = jsNumber(x);
  if (n.isNaN) return n;
  return n > 0 ? n : 0;
}
