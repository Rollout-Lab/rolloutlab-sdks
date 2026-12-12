// A Dart server reading flags with local evaluation.
//
//   ROLLOUTLAB_SERVER_KEY=rl_srv_… dart run example/main.dart
//
// For a Flutter app, see the widget example in README.md.
import 'dart:io';

import 'package:rolloutlab/rolloutlab.dart';

Future<void> main() async {
  final flags = RolloutlabClient(
    sdkKey: Platform.environment['ROLLOUTLAB_SERVER_KEY'] ?? 'rl_srv_demo',
    onError: (e) => stderr.writeln(e),
  );
  await flags.ready(); // after the first fetch, success or failure

  // Server apps pass a context per call.
  final ctx = {'key': 'user-8812', 'plan': 'pro', 'country': 'DE', 'appVersion': '4.2.0'};

  if (flags.isEnabled('checkout.one-page', context: ctx)) {
    print('New one-page checkout');
  } else {
    print('Classic checkout');
  }

  final layout = flags.stringVariation('pricing.annual-first', 'monthly', context: ctx);
  print('Pricing layout: $layout');

  // Why did we get that value?
  print(flags.detail('pricing.annual-first', 'monthly', context: ctx).reason);

  // Record a conversion for experiments.
  flags.track('purchase', value: 49.0, context: ctx);

  // Dart timers keep the process alive: close() flushes events and stops polling.
  await flags.close();
}
