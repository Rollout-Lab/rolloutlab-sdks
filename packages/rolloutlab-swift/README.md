# Rollout Lab Swift SDK

Feature flags for iOS, iPadOS, macOS, tvOS, watchOS and server-side Swift, from [Rollout Lab](https://rolloutlab.dev).
No dependencies, Swift 6 strict-concurrency ready.

```swift
.package(url: "https://github.com/Rollout-Lab/rolloutlab-swift", from: "0.1.0")
```

```swift
import RolloutLab

let flags = RolloutLabClient(sdkKey: "rl_cli_…", context: ["key": "user-1"], cache: UserDefaultsFlagCache())
await flags.ready()

if flags.isEnabled("checkout.one-page") {
    showOnePageCheckout()
}
```

Apps use a client key (`rl_cli_…`): the API evaluates flags, so your targeting rules never ship inside the app.
Servers use a server key (`rl_srv_…`) and evaluate in-process.

Docs: https://rolloutlab.dev/docs/swift/

This package is developed in [Rollout-Lab/rolloutlab-sdks](https://github.com/Rollout-Lab/rolloutlab-sdks) and mirrored
read-only to [Rollout-Lab/rolloutlab-swift](https://github.com/Rollout-Lab/rolloutlab-swift) for Swift Package Manager.
Report issues at https://github.com/Rollout-Lab/rolloutlab-sdks/issues.

## Develop

```sh
swift build
swift test
```

`Tests/RolloutLabTests/Fixtures/sdk_cases.json` holds the evaluation cases every Rollout Lab SDK must pass. It is
generated from the evaluation engine (`@rolloutlab/core`); don't edit it by hand.

## License

MIT. See [LICENSE](LICENSE).
