# Changelog

## 0.1.0

- First release.
- `RolloutLab\Client` with local evaluation (server keys) and remote evaluation (client keys).
- `isEnabled`, `bool`, `string`, `number`, `json`, `variation`, `detail` and `all`, with fallbacks and reasons that
  match `@rolloutlab/js`.
- The ruleset is shared between requests through a cache (a file by default, any PSR-16 cache, or APCu) and
  revalidated with `If-None-Match` once it's older than `pollInterval`. Stale flags are served if the API is down.
- Events are buffered per request and sent at shutdown, after `fastcgi_finish_request` on PHP-FPM.
- No required dependencies: curl or PHP streams by default, or any PSR-18 client through `Psr18Transport`.
- Laravel service provider, facade and `@flag` Blade directive; Symfony bundle.
- Passes the shared Rollout Lab SDK cases.
