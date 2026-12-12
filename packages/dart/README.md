# Rollout Lab for Dart and Flutter

Feature flags, percentage rollouts and A/B/n experiments from [Rollout Lab](https://rolloutlab.dev),
for Flutter apps (iOS, Android, web, desktop) and Dart servers.

- **Flutter apps** use a client key and remote evaluation: your targeting rules never leave the server.
- **Dart servers** use a server key and local evaluation: flags evaluate in microseconds and keep
  working if Rollout Lab is unreachable.
- Same answers as every other Rollout Lab SDK: evaluation and bucketing are tested against shared cases.
- Pure Dart with one dependency (`package:http`), so it runs on every platform Flutter supports.

## Install

```sh
flutter pub add rolloutlab   # Flutter
dart pub add rolloutlab      # Dart
```

## Flutter quick start

```dart
import 'package:flutter/material.dart';
import 'package:rolloutlab/rolloutlab.dart';

final flags = RolloutlabClient(
  sdkKey: 'rl_cli_…', // client key: safe to ship in an app
  context: {'key': deviceId},
);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await flags.ready().timeout(const Duration(seconds: 2), onTimeout: () {});
  runApp(const MyApp());
}

/// Rebuilds whenever flag values change.
class CheckoutButton extends StatelessWidget {
  const CheckoutButton({super.key});

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<List<String>>(
      stream: flags.changes,
      builder: (context, _) => flags.isEnabled('checkout.one-page')
          ? const OnePageCheckoutButton()
          : const ClassicCheckoutButton(),
    );
  }
}
```

After sign-in, switch the context. In remote mode this fetches values for the new user:

```dart
await flags.identify({'key': user.id, 'plan': user.plan, 'appVersion': packageInfo.version});
```

Flush events when the app goes to the background:

```dart
AppLifecycleListener(onHide: () => flags.flush());
```

## Dart server quick start

```dart
import 'dart:io';
import 'package:rolloutlab/rolloutlab.dart';

final flags = RolloutlabClient(sdkKey: Platform.environment['ROLLOUTLAB_SERVER_KEY']!);

Future<void> handle(HttpRequest req, User user) async {
  final ctx = {'key': user.id, 'plan': user.plan, 'country': req.headers.value('cf-ipcountry')};
  if (flags.isEnabled('checkout.one-page', context: ctx)) {
    // new path
  }
}
```

Create one client per process. Call `await flags.close()` on shutdown: it flushes queued events, and
Dart timers keep the process alive until it's called.

## Reading flags

| Method | Returns |
|---|---|
| `isEnabled(key, context:)` | `bool`, `false` if unknown |
| `boolVariation(key, fallback, context:)` | `bool` |
| `stringVariation(key, fallback, context:)` | `String` |
| `numberVariation(key, fallback, context:)` | `num` |
| `jsonVariation(key, fallback, context:)` | `Map<String, Object?>` or `List<Object?>` |
| `variation<T>(key, fallback, context:)` | any flag value |
| `detail(key, fallback, context:)` | `EvalResult` with `value`, `variation` and `reason` |
| `all(context:)` | every flag's value |

Reads never throw. The fallback is returned when the flag doesn't exist, the SDK hasn't loaded yet, or
the value has the wrong type, and `detail()` tells you which (`OFF`, `TARGET_MATCH`, `RULE_MATCH`,
`FALLTHROUGH`, or `ERROR` with `FLAG_NOT_FOUND`, `MALFORMED_FLAG` or `WRONG_TYPE`).

`context:` is optional when the client has a default context (always the case in Flutter apps).

## Offline starts

Pass a `FlagCache` and the SDK stores the last values it fetched, then serves them on the next launch
until a fresh fetch completes. With `shared_preferences`:

```dart
class PrefsFlagCache implements FlagCache {
  PrefsFlagCache(this.prefs);
  final SharedPreferences prefs;
  @override
  Future<String?> read() async => prefs.getString('rolloutlab.flags');
  @override
  Future<void> write(String data) => prefs.setString('rolloutlab.flags', data);
}

final flags = RolloutlabClient(
  sdkKey: 'rl_cli_…',
  context: {'key': deviceId},
  cache: PrefsFlagCache(await SharedPreferences.getInstance()),
);
```

In remote mode, cached values are only reused for the same context key. You can also pass `bootstrap`
values, which are served until the first fetch (or cache restore) completes.

## Options

| Option | Default | What it does |
|---|---|---|
| `sdkKey` | required | Server (`rl_srv_…`) or client (`rl_cli_…`) key. |
| `baseUrl` | `https://api.rolloutlab.dev` | API server. Change it only to reach a different server, such as a local mock in tests. |
| `mode` | from key | `RolloutlabMode.local` or `RolloutlabMode.remote`. |
| `context` | none | Default context. Servers usually pass one per call. |
| `pollInterval` | 30 seconds | How often to refresh flags. `Duration.zero` turns polling off. |
| `flushInterval` | 5 seconds | How often to send events. |
| `bootstrap` | none | Values served before the first fetch. |
| `exposeAll` | `false` | Send an exposure for every evaluation, not only rollouts and experiments. |
| `cache` | none | A `FlagCache` for offline starts. |
| `onError` | none | Called with network, parsing and cache errors. |
| `httpClient` | `http.Client()` | Inject a client, for tests or proxies. |

## Docs

Full guide: [rolloutlab.dev/docs/flutter](https://rolloutlab.dev/docs/flutter/).

## License

MIT. See [LICENSE](LICENSE).
