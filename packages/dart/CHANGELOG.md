## 0.1.0

- First release.
- `RolloutlabClient` with local evaluation (server keys) and remote evaluation (client keys).
- `isEnabled`, `boolVariation`, `stringVariation`, `numberVariation`, `jsonVariation`, `variation`,
  `detail` and `all`, with fallbacks and reasons that match `@rolloutlab/js`.
- `identify`, `track`, `refresh`, `flush` and `close`; ETag polling and batched events.
- `changes` stream for rebuilding Flutter widgets, `bootstrap` values and a pluggable `FlagCache`
  for offline starts.
- Passes the shared Rollout Lab SDK cases on the Dart VM and when compiled to JavaScript.
