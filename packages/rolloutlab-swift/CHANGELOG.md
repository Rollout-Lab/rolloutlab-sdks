# Changelog

## 0.1.0 (unreleased)

First release of the Rollout Lab Swift SDK.

- `RolloutLabClient` for iOS 15+, macOS 12+, tvOS 15+, watchOS 8+ and server-side Swift. No dependencies.
- Remote evaluation with client keys (`rl_cli_…`), local evaluation with server keys (`rl_srv_…`).
- Synchronous, thread-safe reads: `isEnabled`, `bool`, `string`, `number`, `int`, `json`, `decode`, `detail`, `all`.
- `identify(_:)`, `changes` (`AsyncStream`), `onChange`, and `RolloutLabFlags` (`ObservableObject`) for SwiftUI.
- Offline starts with `UserDefaultsFlagCache`, `FileFlagCache` or your own `FlagCache`; `bootstrap` values.
- Pauses polling and flushes events when an iOS or tvOS app moves to the background, refreshes on return.
- Exposure, summary and `track()` events, batched every 5 seconds.
- Passes the shared cross-language evaluation cases.
