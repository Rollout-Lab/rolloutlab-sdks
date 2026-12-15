# Changelog

## 0.1.0

- First release: `Client` with local and remote evaluation, ETag polling, typed reads (`bool`, `string`, `number`,
  `json::<T>`, `variation`, `detail`), `all`, `identify`, `track`, change listeners, batched events and `close`.
- Evaluation engine (`evaluate`, `hash32`, `bucket`) that passes the shared Rollout Lab SDK cases and builds for WASM
  without default features.
