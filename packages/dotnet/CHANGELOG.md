## 0.1.0

- First release: `RolloutLab` and `RolloutLab.Extensions.Hosting` on NuGet, targeting `netstandard2.0` and `net8.0`.
- `RolloutLabClient` with local evaluation (server keys) and remote evaluation (client keys).
- `IsEnabled`, `Bool`, `String`, `Number`, `Json<T>`, `Variation<T>`, `Detail<T>` and `All`, with fallbacks and
  reasons that match `@rolloutlab/js`. Flag reads never throw.
- `ReadyAsync`, `IdentifyAsync`, `Track`, `RefreshAsync`, `FlushAsync`, `CloseAsync` and `IAsyncDisposable`; ETag
  polling, batched events and a `FlagsChanged` event.
- `services.AddRolloutLab(...)`: one client per app through `IHttpClientFactory`, a startup wait for flags and an
  event flush on shutdown.
- Passes the shared Rollout Lab SDK cases.
