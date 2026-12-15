## 0.1.0

- First release.
- `RolloutlabClient` (a daemon thread polls and flushes) and `AsyncRolloutlabClient` (asyncio tasks),
  with local evaluation for server keys and remote evaluation for client keys.
- `is_enabled`, `bool_variation`, `string_variation`, `number_variation`, `json_variation`, `variation`,
  `detail` and `all`, with fallbacks and reasons that match `@rolloutlab/js`.
- `identify`, `track`, `refresh`, `flush` and `close`; ETag polling and batched events. `with` and
  `async with` flush on exit, and the sync client also flushes when the interpreter exits.
- `bootstrap` values, `on_change` listeners and a pluggable HTTP transport for tests.
- No dependencies. Python 3.9 and later. Typed (`py.typed`).
- Passes the shared Rollout Lab SDK cases, including UTF-16 bucketing for non-ASCII keys.
