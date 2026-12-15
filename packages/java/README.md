# Rollout Lab Java and Kotlin SDK

Feature flags and experiments for Java and Kotlin server apps: Spring Boot, Ktor, Micronaut, Quarkus, servlets and
workers. Flags are evaluated in your process, in microseconds, from a ruleset the SDK keeps up to date in the
background. Java 11 or later, no dependencies besides a small nullness-annotations jar.

| Artifact | What |
|---|---|
| `dev.rolloutlab:rolloutlab-java` | The SDK |
| `dev.rolloutlab:rolloutlab-spring-boot-starter` | Auto-configures the SDK in Spring Boot 3 and 4 |
| `dev.rolloutlab:rolloutlab-core` | The evaluation engine on its own (zero dependencies, works on Android) |

```kotlin
implementation("dev.rolloutlab:rolloutlab-java:0.1.0")
```

```java
RolloutlabClient flags = new RolloutlabClient(System.getenv("ROLLOUTLAB_SERVER_KEY"));
flags.awaitReady(Duration.ofSeconds(2));

EvalContext user = EvalContext.builder(userId).set("plan", "pro").build();
if (flags.isEnabled("checkout.one-page", user)) {
  // new path
}
flags.track("checkout.completed", 49, user);

flags.close(); // on shutdown: sends queued events
```

Docs: https://rolloutlab.dev/docs/java/

## Develop

```sh
mvn test      # Java 17+ (the core and the SDK compile for Java 11; the starter needs 17)
```

`rolloutlab-core` runs the shared Rollout Lab SDK cases (`sdk_cases.json`, generated from `@rolloutlab/core`), the same
file every SDK runs, so `Evaluator.java` and `Hash.java` always agree with the other SDKs.

Releasing: [RELEASING.md](RELEASING.md).

## License

MIT
