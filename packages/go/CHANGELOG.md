## 0.1.0

- First release.
- `rolloutlab.New` with local evaluation (server keys) and remote evaluation (client keys).
- `IsEnabled`, `Bool`, `String`, `Number`, `JSON`, `Detail`, `All` and the generic `rolloutlab.Variation[T]`
  (numbers convert to any Go number type, JSON flags decode into structs), with fallbacks and reasons that match
  `@rolloutlab/js`.
- `Identify`, `Track`, `TrackValue`, `Refresh`, `Flush`, `Close` and `Shutdown`; ETag polling and batched events
  that stop on `Close` or when the context passed to `New` is canceled.
- `OnChange` listeners, `Bootstrap` values, and `NewContext`/`FromContext` for HTTP middleware.
- Safe for concurrent use. Standard library only. Go 1.21 or later.
- Passes the shared Rollout Lab SDK cases, including UTF-16 bucketing for non-ASCII keys.
