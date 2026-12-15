# Rollout Lab Android SDK (Kotlin)

Feature flags, percentage rollouts and experiments for native Android apps, from [Rollout Lab](https://rolloutlab.dev).

```kotlin
dependencies {
    implementation("dev.rolloutlab:rolloutlab-android:0.1.0") // coming soon to Maven Central
}
```

```kotlin
val flags = RolloutlabClient(
    sdkKey = "rl_cli_…", // a client key: rules stay on the server
    context = context(userId, "plan" to "pro"),
    cache = SharedPreferencesFlagCache(application),
)
flags.bindToLifecycle(application)

if (flags.isEnabled("checkout.one-page")) showOnePageCheckout()

// Jetpack Compose
val onePage by flags.state("checkout.one-page", false).collectAsState()
```

- Android 6.0 (API 23)+, Kotlin 2.2+. Only dependency: `kotlinx-coroutines-core`. Needs the `INTERNET` permission.
- Remote evaluation with client keys, local evaluation with server keys (also works on any JVM).
- Offline cache for cold starts, polling paused in the background, events flushed when the app leaves the screen,
  backoff on errors.
- Same results as every other Rollout Lab SDK: it passes the shared cases generated from `@rolloutlab/core`.

Docs: https://rolloutlab.dev/docs/android/

## Development

```sh
./gradlew test                 # unit tests + the shared SDK cases (the cases every Rollout Lab SDK shares)
./gradlew publishToMavenLocal  # builds the jar, sources, javadoc and POM into ~/.m2
```

The library is a plain JVM jar compiled against the Android API stubs (`compileOnly`), so it builds without the
Android SDK.

## License

MIT
