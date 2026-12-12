/// Rollout Lab feature flags and experiments for Dart and Flutter.
///
/// ```dart
/// import 'package:rolloutlab/rolloutlab.dart';
///
/// final flags = RolloutlabClient(sdkKey: 'rl_cli_…', context: {'key': userId});
/// await flags.ready();
/// if (flags.isEnabled('checkout.one-page')) { /* new path */ }
/// ```
library;

export 'src/cache.dart' show FlagCache, MemoryFlagCache;
export 'src/client.dart' show RolloutlabClient, RolloutlabException, RolloutlabMode;
export 'src/evaluate.dart' show evaluate;
export 'src/hash.dart' show bucket, hash32;
export 'src/types.dart';
