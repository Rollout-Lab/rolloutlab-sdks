import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rolloutlab/rolloutlab.dart';
import 'package:test/test.dart';

Map<String, Object?> boolFlag(String key, {bool enabled = true, int version = 1, Object? fallthrough}) => {
      'key': key,
      'kind': 'boolean',
      'variations': [
        {'key': 'off', 'value': false},
        {'key': 'on', 'value': true},
      ],
      'config': {
        'enabled': enabled,
        'offVariation': 'off',
        'fallthrough': fallthrough ?? {'variation': 'on'},
        'version': version,
      },
    };

Map<String, Object?> stringFlag(String key) => {
      'key': key,
      'kind': 'string',
      'variations': [
        {'key': 'a', 'value': 'monthly'},
        {'key': 'b', 'value': 'annual'},
      ],
      'config': {
        'enabled': true,
        'offVariation': 'a',
        'fallthrough': {'variation': 'b'},
        'version': 1
      },
    };

/// A fake API that records requests.
class FakeApi {
  List<Map<String, Object?>> flags = [];
  Map<String, Object?> results = {};
  String etag = '"v1"';
  int status = 200;
  final requests = <http.Request>[];
  final events = <Map<String, Object?>>[];

  late final client = MockClient((req) async {
    requests.add(req);
    if (status != 200) return http.Response('{"error":"nope"}', status);
    if (req.url.path == '/sdk/v1/flags') {
      if (req.headers['if-none-match'] == etag) return http.Response('', 304);
      return http.Response(jsonEncode({'flags': flags}), 200, headers: {'etag': etag});
    }
    if (req.url.path == '/sdk/v1/evaluate') return http.Response(jsonEncode({'results': results}), 200);
    if (req.url.path == '/sdk/v1/events') {
      events.addAll(((jsonDecode(req.body) as Map)['events'] as List).cast<Map<String, Object?>>());
      return http.Response('{"ok":true}', 200);
    }
    return http.Response('not found', 404);
  });
}

RolloutlabClient localClient(FakeApi api,
        {Map<String, Object?>? bootstrap, FlagCache? cache, void Function(Object)? onError}) =>
    RolloutlabClient(
      sdkKey: 'rl_srv_test',
      baseUrl: 'https://api.test/',
      pollInterval: Duration.zero,
      flushInterval: Duration.zero,
      httpClient: api.client,
      bootstrap: bootstrap,
      cache: cache,
      onError: onError,
    );

void main() {
  group('local mode', () {
    test('picks local mode for server keys and sends the key header', () async {
      final api = FakeApi()..flags = [boolFlag('beta')];
      final c = localClient(api);
      expect(c.mode, RolloutlabMode.local);
      await c.ready();
      expect(api.requests.single.url.toString(), 'https://api.test/sdk/v1/flags');
      expect(api.requests.single.headers['x-rolloutlab-key'], 'rl_srv_test');
      expect(c.isEnabled('beta', context: {'key': 'u1'}), isTrue);
      await c.close();
    });

    test('typed reads, fallbacks and reasons', () async {
      final api = FakeApi()..flags = [boolFlag('beta'), stringFlag('pricing')];
      final c = localClient(api);
      await c.ready();
      final ctx = {'key': 'u1'};
      expect(c.stringVariation('pricing', 'x', context: ctx), 'annual');
      expect(c.boolVariation('missing', true, context: ctx), isTrue);
      final d = c.detail('missing', true, context: ctx);
      expect(d.reason.errorKind, EvalErrorKind.flagNotFound);
      expect(d.flagKey, 'missing');
      // wrong-type fallback returns the fallback with WRONG_TYPE
      final w = c.detail('pricing', 5, context: ctx);
      expect(w.value, 5);
      expect(w.reason.errorKind, EvalErrorKind.wrongType);
      expect(c.numberVariation('pricing', 5, context: ctx), 5);
      expect(c.all(context: ctx), {'beta': true, 'pricing': 'annual'});
      await c.close();
    });

    test('no context in local mode returns the fallback', () async {
      final api = FakeApi()..flags = [boolFlag('beta')];
      final c = localClient(api);
      await c.ready();
      expect(c.detail('beta', false).reason.kind, EvalReasonKind.error);
      expect(c.isEnabled('beta'), isFalse);
      await c.close();
    });

    test('sends If-None-Match and treats 304 as no change', () async {
      final api = FakeApi()..flags = [boolFlag('beta')];
      final c = localClient(api);
      await c.ready();
      await c.refresh();
      expect(api.requests.last.headers['if-none-match'], '"v1"');
      expect(c.isEnabled('beta', context: {'key': 'u'}), isTrue);
      await c.close();
    });

    test('emits changed keys when versions change', () async {
      final api = FakeApi()..flags = [boolFlag('a'), boolFlag('b')];
      final c = localClient(api);
      final seen = <List<String>>[];
      c.onChange(seen.add);
      await c.ready();
      api
        ..flags = [boolFlag('a'), boolFlag('b', version: 2, enabled: false)]
        ..etag = '"v2"';
      await c.refresh();
      await pumpEventQueue();
      expect(seen, [
        ['a', 'b'],
        ['b'],
      ]);
      expect(c.isEnabled('b', context: {'key': 'u'}), isFalse);
      await c.close();
    });

    test('bootstrap values are served until the first fetch, and errors go to onError', () async {
      final api = FakeApi()..status = 500;
      final errors = <Object>[];
      final c = localClient(api, bootstrap: {'beta': true}, onError: errors.add);
      expect(c.isEnabled('beta', context: {'key': 'u'}), isTrue);
      await c.ready();
      expect(errors.single, isA<RolloutlabException>());
      expect(c.isEnabled('beta', context: {'key': 'u'}), isTrue);
      await c.close();
    });

    test('offline cache restores the last ruleset', () async {
      final cache = MemoryFlagCache();
      final api = FakeApi()..flags = [boolFlag('beta')];
      final c1 = localClient(api, cache: cache);
      await c1.ready();
      await c1.close();
      expect(cache.data, isNotNull);

      final offline = FakeApi()..status = 503;
      final c2 = localClient(offline, cache: cache, onError: (_) {});
      await c2.ready();
      expect(c2.isEnabled('beta', context: {'key': 'u'}), isTrue);
      await c2.close();

      // a different SDK key ignores the cache
      final c3 = RolloutlabClient(
        sdkKey: 'rl_srv_other',
        pollInterval: Duration.zero,
        flushInterval: Duration.zero,
        httpClient: offline.client,
        cache: cache,
        onError: (_) {},
      );
      await c3.ready();
      expect(c3.isEnabled('beta', context: {'key': 'u'}), isFalse);
      await c3.close();
    });
  });

  group('remote mode', () {
    test('picks remote mode for client keys and posts the context', () async {
      final api = FakeApi()
        ..results = {
          'pricing': {
            'flagKey': 'pricing',
            'value': 'annual',
            'variation': 'b',
            'reason': {'kind': 'FALLTHROUGH', 'inRollout': false},
          },
        };
      final c = RolloutlabClient(
        sdkKey: 'rl_cli_test',
        baseUrl: 'https://api.test',
        context: {'key': 'anon-1'},
        pollInterval: Duration.zero,
        flushInterval: Duration.zero,
        httpClient: api.client,
      );
      expect(c.mode, RolloutlabMode.remote);
      await c.ready();
      expect(jsonDecode(api.requests.single.body), {
        'context': {'key': 'anon-1'},
      });
      expect(c.stringVariation('pricing', 'monthly'), 'annual');
      expect(c.detail('nope', 'x').reason.errorKind, EvalErrorKind.flagNotFound);

      final changes = <List<String>>[];
      final sub = c.changes.listen(changes.add);
      api.results = {
        'pricing': {
          'value': 'monthly',
          'variation': 'a',
          'reason': {'kind': 'RULE_MATCH', 'ruleId': 'r1'}
        },
      };
      await c.identify({'key': 'user-9', 'plan': 'pro'});
      await pumpEventQueue();
      expect(jsonDecode(api.requests.last.body), {
        'context': {'key': 'user-9', 'plan': 'pro'},
      });
      expect(changes, [
        ['pricing'],
      ]);
      expect(c.detail('pricing', '').reason.ruleId, 'r1');
      expect(c.all(), {'pricing': 'monthly'});
      await sub.cancel();
      await c.close();
    });

    test('remote cache is only reused for the same context key', () async {
      final cache = MemoryFlagCache();
      final api = FakeApi()
        ..results = {
          'beta': {
            'value': true,
            'variation': 'on',
            'reason': {'kind': 'FALLTHROUGH'}
          },
        };
      RolloutlabClient make(FakeApi a, String key) => RolloutlabClient(
            sdkKey: 'rl_cli_test',
            context: {'key': key},
            pollInterval: Duration.zero,
            flushInterval: Duration.zero,
            httpClient: a.client,
            cache: cache,
            onError: (_) {},
          );
      final c1 = make(api, 'u1');
      await c1.ready();
      await c1.close();

      final offline = FakeApi()..status = 500;
      final same = make(offline, 'u1');
      await same.ready();
      expect(same.isEnabled('beta'), isTrue);
      await same.close();
      final other = make(offline, 'u2');
      await other.ready();
      expect(other.isEnabled('beta'), isFalse);
      await other.close();
    });
  });

  group('events', () {
    test('dedupes exposures, sends summaries and tracks', () async {
      final rollout = {
        'rollout': [
          {'variation': 'off', 'weight': 50},
          {'variation': 'on', 'weight': 50},
        ],
      };
      final api = FakeApi()..flags = [boolFlag('exp', fallthrough: rollout), boolFlag('plain')];
      final c = localClient(api);
      await c.ready();
      for (var i = 0; i < 3; i++) {
        c.isEnabled('exp', context: {'key': 'u1'});
        c.isEnabled('plain', context: {'key': 'u1'});
      }
      c.track('purchase', value: 9.5, context: {'key': 'u1'});
      await c.flush();
      final byType = <String, List<Map<String, Object?>>>{};
      for (final e in api.events) {
        byType.putIfAbsent(e['type'] as String, () => []).add(e);
      }
      expect(byType['exposure']!.single['flagKey'], 'exp');
      expect(byType['evaluation']!.single['flagKey'], 'plain');
      expect(byType['track']!.single, containsPair('value', 9.5));
      expect(byType['summary']!.map((e) => e['value']), [3, 3]);
      expect(byType['summary']!.map((e) => e['contextKey']).toSet(), {'sdk'});
      await c.close();
    });

    test('batches of up to 1000 and re-queues on failure', () async {
      final api = FakeApi()..flags = [boolFlag('beta')];
      final c = localClient(api);
      await c.ready();
      for (var i = 0; i < 2500; i++) {
        c.track('m', context: {'key': 'u$i'});
      }
      api.status = 500;
      await expectLater(c.flush(), throwsA(isA<RolloutlabException>()));
      api.status = 200;
      final before = api.requests.length;
      await c.flush();
      final posts = api.requests.skip(before).where((r) => r.url.path == '/sdk/v1/events').toList();
      expect(posts.map((r) => ((jsonDecode(r.body) as Map)['events'] as List).length), [1000, 1000, 500]);
      expect(api.events, hasLength(2500));
      await c.close();
    });

    test('close flushes and stops the timers', () async {
      final api = FakeApi()..flags = [boolFlag('beta')];
      final c = RolloutlabClient(
        sdkKey: 'rl_srv_test',
        pollInterval: const Duration(milliseconds: 10),
        flushInterval: const Duration(milliseconds: 10),
        httpClient: api.client,
      );
      await c.ready();
      c.track('m', context: {'key': 'u'});
      await c.close();
      expect(api.events.where((e) => e['type'] == 'track'), hasLength(1));
      final n = api.requests.length;
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(api.requests.length, n);
    });
  });

  test('polling refreshes on the interval', () async {
    final api = FakeApi()..flags = [boolFlag('beta', enabled: false)];
    final c = RolloutlabClient(
      sdkKey: 'rl_srv_test',
      pollInterval: const Duration(milliseconds: 20),
      flushInterval: Duration.zero,
      httpClient: api.client,
    );
    await c.ready();
    expect(c.isEnabled('beta', context: {'key': 'u'}), isFalse);
    final changed = Completer<List<String>>();
    c.onChange((k) => changed.isCompleted ? null : changed.complete(k));
    api
      ..flags = [boolFlag('beta', version: 2)]
      ..etag = '"v2"';
    expect(await changed.future.timeout(const Duration(seconds: 2)), ['beta']);
    expect(c.isEnabled('beta', context: {'key': 'u'}), isTrue);
    await c.close();
  });
}
