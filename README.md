# Rollout Lab SDKs

**Feature flags your agent runs for you.** This repo holds the open-source parts of
[Rollout Lab](https://rolloutlab.dev), under the MIT license.

## SDKs

| Language | Package | Folder | Docs |
|---|---|---|---|
| JavaScript and TypeScript (browsers, Node, Bun, Deno, edge) | [`@rolloutlab/js`](https://www.npmjs.com/package/@rolloutlab/js) on npm | [`packages/js`](packages/js) | [Guide](https://rolloutlab.dev/docs/sdk/) |
| Flutter and Dart | `rolloutlab` on pub.dev (coming soon) | [`packages/dart`](packages/dart) | [Guide](https://rolloutlab.dev/docs/flutter/) |
| Go | `rolloutlab.dev/go` (coming soon) | [`packages/go`](packages/go) | [Guide](https://rolloutlab.dev/docs/go/) |
| Python | `rolloutlab` on PyPI (coming soon) | [`packages/python`](packages/python) | [Guide](https://rolloutlab.dev/docs/python/) |
| Ruby | `rolloutlab` on RubyGems (coming soon) | [`packages/ruby`](packages/ruby) | [Guide](https://rolloutlab.dev/docs/ruby/) |
| C# and .NET | `RolloutLab` on NuGet (coming soon) | [`packages/dotnet`](packages/dotnet) | [Guide](https://rolloutlab.dev/docs/dotnet/) |
| Java and Kotlin servers, Spring Boot | `dev.rolloutlab:rolloutlab-java` on Maven Central (coming soon) | [`packages/java`](packages/java) | [Guide](https://rolloutlab.dev/docs/java/) |
| Android (Kotlin, Jetpack Compose) | `dev.rolloutlab:rolloutlab-android` on Maven Central (coming soon) | [`packages/android`](packages/android) | [Guide](https://rolloutlab.dev/docs/android/) |
| Swift (iOS, macOS, tvOS, watchOS, server) | `RolloutLab` Swift package (coming soon) | [`packages/rolloutlab-swift`](packages/rolloutlab-swift) | [Guide](https://rolloutlab.dev/docs/swift/) |
| PHP, Laravel, Symfony, WordPress | `rolloutlab/rolloutlab` on Packagist (coming soon) | [`packages/php`](packages/php) | [Guide](https://rolloutlab.dev/docs/php/) |
| Rust (Axum, Actix Web, Tokio) | `rolloutlab` on crates.io (coming soon) | [`packages/rust`](packages/rust) | [Guide](https://rolloutlab.dev/docs/rust/) |

Packages marked coming soon aren't on their registry yet, but you can use them today: each package's README shows how
to install it from this repository, right under its install command.

Also here:

| Folder | What |
|---|---|
| [`packages/core`](packages/core) | [`@rolloutlab/core`](https://www.npmjs.com/package/@rolloutlab/core): the evaluation engine and experiment statistics (zero dependencies, runs anywhere) |
| [`packages/cli`](packages/cli) | [`rolloutlab`](https://www.npmjs.com/package/rolloutlab): the CLI and the MCP server for coding agents (`npx rolloutlab mcp`) |
| [`integrations/agent-plugin`](integrations/agent-plugin) | One plugin for Claude Code (`.claude-plugin`) and Grok Build (`.grok-plugin`) |

Every SDK gives the same answer for the same flag and context: they all run the same test cases, generated from
`@rolloutlab/core`.

## Quick start

1. Create a free account at [rolloutlab.dev](https://rolloutlab.dev) and a flag, or run `npx rolloutlab login` and
   `npx rolloutlab flags create checkout.one-page`.
2. Copy your environment's server key (`rl_srv_…`) from the dashboard, or run `npx rolloutlab keys`.
3. Read the flag:

```ts
import { createClient } from "@rolloutlab/js";

const flags = createClient({ sdkKey: process.env.ROLLOUTLAB_SERVER_KEY! });
await flags.ready();
if (flags.isEnabled("checkout.one-page", { key: user.id })) { /* new path */ }
```

Want to see it first? The [examples](https://github.com/Rollout-Lab/rolloutlab-examples) run the same small app in every
language, without an account. Stuck? See [Troubleshooting](https://rolloutlab.dev/docs/sdk/#troubleshooting).

## Agent plugin

- **Claude Code:** `/plugin marketplace add Rollout-Lab/rolloutlab-sdks` then `/plugin install rolloutlab@rolloutlab`
- **Grok Build:** `grok plugin install ./integrations/agent-plugin --trust`

## Develop

```sh
npm install
npm run build
npm test

cd packages/dart && dart pub get && dart test                                # Dart SDK
cd packages/go && go test -race ./...                                        # Go SDK
cd packages/ruby && rake test                                                # Ruby SDK
cd packages/python && PYTHONPATH=src python -m unittest discover -s tests    # Python SDK
cd packages/dotnet && dotnet test                                            # .NET SDK
cd packages/java && mvn test                                                 # Java SDK (Java 17+)
cd packages/android && ./gradlew test                                        # Android SDK (no Android SDK needed)
cd packages/rolloutlab-swift && swift test                                   # Swift SDK
cd packages/php && composer update && vendor/bin/phpunit                     # PHP SDK
cd packages/rust && cargo test                                               # Rust SDK
```

Each SDK lives here under `packages/`. Swift, PHP and Go are also mirrored, read-only, to their own repos
(rolloutlab-swift, rolloutlab-php, rolloutlab-go) because their package managers need the package at a repo root.
Open issues and pull requests here.

The JS SDK and CLI integration tests run against the hosted API's test harness in Rollout Lab's main
repository before each sync. This repo's tests cover the engine and build every package.

## License

MIT. See [LICENSE](LICENSE).
