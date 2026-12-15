# Rollout Lab SDKs

**Feature flags your agent runs for you.** This repo holds the open-source parts of
[Rollout Lab](https://rolloutlab.dev), under the MIT license.

```
packages/
  core/          @rolloutlab/core: evaluation engine + experiment stats (zero deps, runs anywhere)
  js/            @rolloutlab/js: SDK for browsers, Node, Bun, Deno and edge runtimes
  cli/           rolloutlab: CLI + MCP server (`npx rolloutlab mcp`)
  dart/          rolloutlab on pub.dev: SDK for Flutter apps and Dart servers
  go/            rolloutlab.dev/go: Go SDK (mirrored read-only to Rollout-Lab/rolloutlab-go)
  ruby/          rolloutlab on RubyGems: SDK for Rails, Sinatra, Sidekiq and other Ruby apps
  python/        rolloutlab on PyPI: SDK for Python servers, workers and scripts (sync and asyncio)
  dotnet/        RolloutLab on NuGet: SDK for ASP.NET Core, workers, MAUI and Unity
  java/          dev.rolloutlab:rolloutlab-java on Maven Central: SDK for Java and Kotlin servers, plus a Spring Boot starter
  rust/          rolloutlab on crates.io: SDK for Rust servers (Axum, Actix Web, Tokio)
integrations/
  agent-plugin/  One plugin for Claude Code (.claude-plugin) and Grok Build (.grok-plugin)
```

Docs: https://rolloutlab.dev/docs

## Install

```sh
npm i @rolloutlab/js     # SDK
npx rolloutlab --help    # CLI and MCP server
flutter pub add rolloutlab   # Flutter / Dart SDK
bundle add rolloutlab        # Ruby SDK
pip install rolloutlab       # Python SDK
dotnet add package RolloutLab   # C# / .NET SDK
# Java / Kotlin: dev.rolloutlab:rolloutlab-java (Gradle or Maven)
```

```ts
import { createClient } from "@rolloutlab/js";

const flags = createClient({ sdkKey: process.env.ROLLOUTLAB_SERVER_KEY! });
await flags.ready();
if (flags.isEnabled("checkout.one-page", { key: user.id })) { /* new path */ }
```

## Agent plugin

- **Claude Code:** `/plugin marketplace add Rollout-Lab/rolloutlab-sdks` then `/plugin install rolloutlab@rolloutlab`
- **Grok Build:** `grok plugin install ./integrations/agent-plugin --trust`

## Develop

```sh
npm install
npm run build
npm test

cd packages/dart && dart pub get && dart test   # Dart SDK
cd packages/go && go test -race ./...           # Go SDK
cd packages/ruby && rake test                   # Ruby SDK (uses the shared cases in packages/dart/test/fixtures)
cd packages/python && PYTHONPATH=src python -m unittest discover -s tests   # Python SDK
cd packages/dotnet && dotnet test               # .NET SDK
cd packages/java && mvn test                     # Java SDK (Java 17+ for the Spring Boot starter)
cd packages/rust && cargo test                     # Rust SDK
```

Each SDK lives here under `packages/`. Swift, PHP and Go are also mirrored, read-only, to their own repos
(rolloutlab-swift, rolloutlab-php, rolloutlab-go) because their package managers need the package at a repo root.
Open issues and pull requests here.

The JS SDK and CLI integration tests run against the hosted API's test harness in Rollout Lab's main
repository before each sync. This repo's tests cover the engine and build every package.

## License

MIT. See [LICENSE](LICENSE).
