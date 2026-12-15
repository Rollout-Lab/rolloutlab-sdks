# Changelog

## 0.1.0

- First release.
- `Rolloutlab::Client` with local evaluation (server keys) and remote evaluation (client keys).
- `enabled?`, `bool`, `string`, `number`, `json`, `variation`, `detail` and `all`, with fallbacks and
  reasons that match `@rolloutlab/js`.
- `identify`, `track`, `on_change`, `refresh`, `flush` and `close`; ETag polling and batched events.
- Thread-safe, with a background poller that doesn't keep the process alive and restarts after fork
  (Puma, Unicorn, Sidekiq Swarm).
- `Rolloutlab.configure` shared client with an `at_exit` flush, and a Railtie for Rails.
- Passes the shared Rollout Lab SDK cases, including UTF-16 bucketing of non-ASCII keys.
