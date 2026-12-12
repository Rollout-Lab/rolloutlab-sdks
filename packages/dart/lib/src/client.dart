import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'cache.dart';
import 'evaluate.dart';
import 'hash.dart';
import 'js.dart';
import 'types.dart';

/// How the client evaluates flags.
enum RolloutlabMode {
  /// Download the ruleset and evaluate in-process. Needs a server key (`rl_srv_…`).
  local,

  /// Ask the API to evaluate for the current context. Rules never leave the server.
  /// Use with a client key (`rl_cli_…`) in Flutter and other apps users can inspect.
  remote,
}

/// Feature flag client for Dart servers and Flutter apps.
///
/// Create one per process (or app) and reuse it. Flag reads never throw: on any problem
/// they return the fallback, and [detail] tells you why.
class RolloutlabClient {
  /// Creates a client and starts the first fetch. Await [ready] before reading flags if
  /// you need live values.
  RolloutlabClient({
    required this.sdkKey,
    String baseUrl = 'https://api.rolloutlab.dev',
    RolloutlabMode? mode,
    EvalContext? context,
    this.pollInterval = const Duration(seconds: 30),
    this.flushInterval = const Duration(seconds: 5),
    Map<String, Object?>? bootstrap,
    this.exposeAll = false,
    this.cache,
    this.onError,
    http.Client? httpClient,
  })  : baseUrl = baseUrl.replaceFirst(RegExp(r'/$'), ''),
        mode = mode ?? (sdkKey.startsWith('rl_srv_') ? RolloutlabMode.local : RolloutlabMode.remote),
        bootstrap = bootstrap ?? const {},
        _context = context,
        _http = httpClient ?? http.Client(),
        _ownsHttp = httpClient == null {
    _ready = _start();
    if (pollInterval > Duration.zero) {
      _timers.add(Timer.periodic(pollInterval, (_) => _guard(refresh)));
    }
    if (flushInterval > Duration.zero) {
      _timers.add(Timer.periodic(flushInterval, (_) => _guard(flush)));
    }
  }

  /// Server key (`rl_srv_…`) for local evaluation, or client key (`rl_cli_…`) for apps.
  final String sdkKey;

  /// API base URL. Change it only to reach a different server, such as a local mock in tests.
  final String baseUrl;

  /// Defaults to [RolloutlabMode.local] for `rl_srv_` keys and [RolloutlabMode.remote] otherwise.
  final RolloutlabMode mode;

  /// How often to refresh flags. [Duration.zero] turns polling off.
  final Duration pollInterval;

  /// How often to send exposure and track events. [Duration.zero] turns the timer off.
  final Duration flushInterval;

  /// Values served before the first fetch completes (and for flags that error).
  final Map<String, Object?> bootstrap;

  /// Send an exposure for every evaluation, not only rollouts and experiments.
  final bool exposeAll;

  /// Where to keep the last fetched flags between app launches. See [FlagCache].
  final FlagCache? cache;

  /// Called with network, parsing and cache errors. Flag reads never throw.
  final void Function(Object error)? onError;

  final http.Client _http;
  final bool _ownsHttp;
  EvalContext? _context;
  Map<String, Map<String, Object?>> _ruleset = {};
  Map<String, EvalResult> _remote = {};
  String? _etag;
  bool _fetched = false;
  final List<Map<String, Object?>> _queue = [];
  final Set<String> _seen = {};
  final Map<String, int> _served = {};
  final List<Timer> _timers = [];
  final StreamController<List<String>> _changes = StreamController.broadcast();
  late final Future<void> _ready;
  bool _closed = false;

  /// The current default context.
  EvalContext? get context => _context;

  /// Completes after the first fetch, whether it succeeded or failed. Never throws.
  Future<void> ready() => _ready;

  /// Emits the keys whose values changed after each fetch (and after restoring the cache).
  ///
  /// In Flutter, wrap widgets in a `StreamBuilder` on this stream to rebuild on changes.
  Stream<List<String>> get changes => _changes.stream;

  /// Calls [listener] with the keys that changed. Returns a function that removes it.
  void Function() onChange(void Function(List<String> keys) listener) {
    final sub = _changes.stream.listen(listener);
    return () => sub.cancel();
  }

  Future<void> _start() async {
    await _restoreCache();
    try {
      await refresh();
    } catch (e) {
      onError?.call(e);
    }
  }

  void _guard(Future<void> Function() fn) {
    fn().catchError((Object e) => onError?.call(e));
  }

  Map<String, String> get _headers => {'x-rolloutlab-key': sdkKey, 'content-type': 'application/json'};

  /// Re-fetch flags now. Emits on [changes] with the keys whose values changed. Throws on
  /// network errors (the polling timer reports them to [onError] instead).
  Future<void> refresh() async {
    if (_closed) return;
    if (mode == RolloutlabMode.local) {
      final res = await _http.get(Uri.parse('$baseUrl/sdk/v1/flags'), headers: {
        ..._headers,
        if (_etag != null) 'if-none-match': _etag!,
      });
      if (res.statusCode == 304) return;
      if (res.statusCode < 200 || res.statusCode > 299) {
        throw RolloutlabException('GET /sdk/v1/flags failed (${res.statusCode})');
      }
      final body = jsonDecode(res.body) as Map<String, Object?>;
      final flags = (body['flags'] as List).cast<Map<String, Object?>>();
      _etag = res.headers['etag'];
      _applyRuleset(flags);
      _fetched = true;
      await _saveCache({'flags': flags, 'etag': _etag});
    } else {
      final ctx = _context;
      if (ctx == null) return;
      final res = await _http.post(
        Uri.parse('$baseUrl/sdk/v1/evaluate'),
        headers: _headers,
        body: jsonEncode({'context': ctx}),
      );
      if (res.statusCode < 200 || res.statusCode > 299) {
        throw RolloutlabException('POST /sdk/v1/evaluate failed (${res.statusCode})');
      }
      final body = jsonDecode(res.body) as Map<String, Object?>;
      final raw = (body['results'] as Map).cast<String, Object?>();
      _applyRemote(raw);
      _fetched = true;
      await _saveCache({'contextKey': jsString(ctx['key'] ?? missing), 'results': raw});
    }
  }

  void _applyRuleset(List<Map<String, Object?>> flags) {
    int? version(Map<String, Object?>? f) {
      final c = f?['config'];
      return c is Map && c['version'] is num ? (c['version'] as num).toInt() : null;
    }

    final changed = <String>[
      for (final f in flags)
        if (version(_ruleset[f['key']]) != version(f) || !_ruleset.containsKey(f['key'])) f['key'] as String,
    ];
    _ruleset = {for (final f in flags) f['key'] as String: f};
    _emit(changed);
  }

  void _applyRemote(Map<String, Object?> raw) {
    final results = {
      for (final e in raw.entries)
        if (e.value is Map) e.key: EvalResult.fromJson(e.key, (e.value as Map).cast<String, Object?>()),
    };
    final changed = [
      for (final k in results.keys)
        if (!_remote.containsKey(k) || jsonEncode(_remote[k]!.value) != jsonEncode(results[k]!.value)) k,
    ];
    _remote = results;
    _emit(changed);
  }

  void _emit(List<String> keys) {
    if (keys.isNotEmpty && !_changes.isClosed) _changes.add(List.unmodifiable(keys));
  }

  String get _cacheId => hash32(sdkKey).toRadixString(16);

  Future<void> _saveCache(Map<String, Object?> data) async {
    final c = cache;
    if (c == null) return;
    try {
      await c.write(jsonEncode({'v': 1, 'sdk': _cacheId, 'mode': mode.name, ...data}));
    } catch (e) {
      onError?.call(e);
    }
  }

  Future<void> _restoreCache() async {
    final c = cache;
    if (c == null) return;
    try {
      final s = await c.read();
      if (s == null || _fetched) return;
      final data = jsonDecode(s) as Map<String, Object?>;
      if (data['v'] != 1 || data['sdk'] != _cacheId || data['mode'] != mode.name) return;
      if (mode == RolloutlabMode.local) {
        _etag = data['etag'] as String?;
        _applyRuleset((data['flags'] as List).cast<Map<String, Object?>>());
      } else {
        // values were evaluated for one context; only reuse them for the same one
        if (_context == null || data['contextKey'] != jsString(_context!['key'] ?? missing)) return;
        _applyRemote((data['results'] as Map).cast<String, Object?>());
      }
    } catch (e) {
      onError?.call(e);
    }
  }

  /// Switch the default context, e.g. after sign-in. In remote mode this re-fetches.
  Future<void> identify(EvalContext context) async {
    _context = context;
    if (mode == RolloutlabMode.remote) await refresh();
  }

  /// Full evaluation result with the variation and reason. Useful for debugging.
  EvalResult detail(String key, Object? fallback, {EvalContext? context}) {
    final ctx = context ?? _context;
    EvalResult r;
    if (mode == RolloutlabMode.local) {
      if (ctx == null) {
        return EvalResult(
            flagKey: key,
            value: fallback,
            variation: null,
            reason: const EvalReason.error(EvalErrorKind.malformedFlag));
      }
      r = evaluate(_ruleset[key], ctx, fallback);
    } else {
      r = _remote[key] ??
          EvalResult(
              flagKey: key,
              value: fallback,
              variation: null,
              reason: const EvalReason.error(EvalErrorKind.flagNotFound));
    }
    if (r.reason.kind == EvalReasonKind.error && bootstrap.containsKey(key)) {
      r = r.copyWith(value: bootstrap[key]);
    }
    if (r.reason.kind != EvalReasonKind.error && fallback != null && jsTypeof(fallback) != jsTypeof(r.value)) {
      r = r.copyWith(value: fallback, reason: const EvalReason.error(EvalErrorKind.wrongType));
    }
    if (ctx != null && (r.variation ?? '').isNotEmpty) _recordExposure(key, r, jsString(ctx['key'] ?? missing));
    return r.copyWith(flagKey: key);
  }

  /// The flag's value, or [fallback] if it's missing, not loaded or not a [T].
  T variation<T>(String key, T fallback, {EvalContext? context}) {
    final v = detail(key, fallback, context: context).value;
    return v is T ? v : fallback;
  }

  /// True only if the flag exists and serves `true`.
  bool isEnabled(String key, {EvalContext? context}) => boolVariation(key, false, context: context);

  /// A boolean flag's value.
  bool boolVariation(String key, bool fallback, {EvalContext? context}) =>
      variation<bool>(key, fallback, context: context);

  /// A string flag's value.
  String stringVariation(String key, String fallback, {EvalContext? context}) =>
      variation<String>(key, fallback, context: context);

  /// A number flag's value. JSON numbers arrive as `int` or `double`; use `.toInt()` or
  /// `.toDouble()` as needed.
  num numberVariation(String key, num fallback, {EvalContext? context}) =>
      variation<num>(key, fallback, context: context);

  /// A JSON flag's value: a `Map<String, Object?>` or `List<Object?>`.
  T jsonVariation<T extends Object>(String key, T fallback, {EvalContext? context}) =>
      variation<T>(key, fallback, context: context);

  /// Every flag's value for [context] (local mode) or the current context (remote mode).
  Map<String, Object?> all({EvalContext? context}) {
    if (mode == RolloutlabMode.remote) return {for (final e in _remote.entries) e.key: e.value.value};
    final ctx = context ?? _context;
    if (ctx == null) return {};
    return {for (final f in _ruleset.values) f['key'] as String: evaluate(f, ctx).value};
  }

  /// Record a conversion or metric event for experiments.
  void track(String metric, {num? value, EvalContext? context}) {
    final ctx = context ?? _context;
    if (ctx == null) return;
    _queue.add({
      'type': 'track',
      'metric': metric,
      if (value != null) 'value': value,
      'contextKey': jsString(ctx['key'] ?? missing),
      'ts': DateTime.now().millisecondsSinceEpoch,
    });
  }

  void _recordExposure(String flagKey, EvalResult r, String contextKey) {
    final sk = '$flagKey\u0000${r.variation}';
    _served[sk] = (_served[sk] ?? 0) + 1;
    final id = '$sk\u0000$contextKey';
    if (!_seen.add(id)) return;
    if (_seen.length > 50000) _seen.clear();
    final exposure = exposeAll || r.reason.inRollout == true;
    _queue.add({
      'type': exposure ? 'exposure' : 'evaluation',
      'flagKey': flagKey,
      'variation': r.variation,
      'contextKey': contextKey,
      'ts': DateTime.now().millisecondsSinceEpoch,
    });
  }

  /// Send queued events now. Call before the app is backgrounded or the server exits.
  Future<void> flush() async {
    if (_served.isNotEmpty) {
      final ctx = _context == null ? 'sdk' : jsString(_context!['key'] ?? missing);
      final now = DateTime.now().millisecondsSinceEpoch;
      for (final e in _served.entries) {
        final i = e.key.indexOf('\u0000');
        _queue.add({
          'type': 'summary',
          'flagKey': e.key.substring(0, i),
          'variation': e.key.substring(i + 1),
          'value': e.value,
          'contextKey': ctx,
          'ts': now,
        });
      }
      _served.clear();
    }
    if (_queue.isEmpty) return;
    final n = _queue.length < 1000 ? _queue.length : 1000;
    final batch = _queue.sublist(0, n);
    _queue.removeRange(0, n);
    try {
      final res = await _http.post(
        Uri.parse('$baseUrl/sdk/v1/events'),
        headers: _headers,
        body: jsonEncode({'events': batch}),
      );
      if (res.statusCode < 200 || res.statusCode > 299) {
        throw RolloutlabException('POST /sdk/v1/events failed (${res.statusCode})');
      }
    } catch (_) {
      // put events back (bounded) and surface the error
      final room = (5000 - _queue.length).clamp(0, batch.length);
      _queue.insertAll(0, batch.sublist(0, room));
      rethrow;
    }
    if (_queue.isNotEmpty) await flush();
  }

  /// Stops polling, flushes queued events and releases the HTTP client.
  ///
  /// Dart timers keep a process alive, so a Dart server or CLI must call this on shutdown.
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    for (final t in _timers) {
      t.cancel();
    }
    try {
      await flush();
    } catch (e) {
      onError?.call(e);
    }
    await _changes.close();
    if (_ownsHttp) _http.close();
  }
}

/// A failed request to the Rollout Lab API. Passed to [RolloutlabClient.onError].
class RolloutlabException implements Exception {
  RolloutlabException(this.message);
  final String message;
  @override
  String toString() => 'rolloutlab: $message';
}
