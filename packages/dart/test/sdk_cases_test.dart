// Runs the cross-language cases generated from @rolloutlab/core
// (packages/core/test/sdk-cases.ts in the Rollout Lab repo).
import 'dart:convert';
import 'dart:io';

import 'package:rolloutlab/rolloutlab.dart';
import 'package:test/test.dart';

void main() {
  final cases = jsonDecode(File('test/fixtures/sdk_cases.json').readAsStringSync()) as Map<String, Object?>;

  test('suite version', () => expect(cases['version'], 1));

  group('hash32', () {
    for (final c in (cases['hash'] as List).cast<Map<String, Object?>>()) {
      final input = c['input'] as String;
      test(jsonEncode(input.length > 40 ? '${input.substring(0, 40)}…' : input), () {
        expect(hash32(input), c['hash32']);
      });
    }
  });

  group('bucket', () {
    for (final c in (cases['bucket'] as List).cast<Map<String, Object?>>()) {
      test('${jsonEncode(c['seed'])} / ${jsonEncode(c['value'])}', () {
        expect(bucket(c['seed'] as String, c['value'] as String), (c['bucket'] as num).toDouble());
      });
    }
  });

  group('evaluate', () {
    for (final c in (cases['evaluations'] as List).cast<Map<String, Object?>>()) {
      test(c['name'] as String, () {
        final r = evaluate(
          c['flag'] as Map<String, Object?>?,
          c['context'] as Map<String, Object?>,
          c['fallback'],
        );
        final expected = c['expected'] as Map<String, Object?>;
        expect(
          {'value': r.value, 'variation': r.variation, 'reason': r.reason.toJson()},
          expected,
        );
      });
    }
  });
}
