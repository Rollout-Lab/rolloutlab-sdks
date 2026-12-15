---
name: rolloutlab-flags
description: "Ship a code change behind a Rollout Lab feature flag and roll it out safely. Use when the user asks to put something behind a flag, do a gradual or percentage rollout, add a kill switch, target a feature to specific users, or when a change is risky enough that it should be reversible without a deploy."
---

# Shipping behind a Rollout Lab flag

You have the `rolloutlab` MCP tools. Prefer them over raw HTTP. If they are missing, use
`npx rolloutlab --help` (same capabilities from the shell).

## 1. Check the connection
Call `whoami` once. If the tools are missing or it asks for sign-in, follow the connect skill: in
Claude Code that's `/mcp` → rolloutlab → Authenticate (a browser sign-in). With the local server, it's
`npx rolloutlab login`. Never ask the user to paste a token into the chat or a file.
Use `project` from `.rolloutlab.json`. If there's none, call `list_projects` and ask which one, then
write `.rolloutlab.json` (or run `npx rolloutlab init --project <key>`). The hosted server has no
default project, so pass `project` on every call.

## 2. Create the flag
- Key: lowercase kebab-case, namespaced by area — `checkout.one-page`, `search.semantic-ranking`.
  Search first with `list_flags` (`query`) so you don't create a duplicate.
- `description`: one sentence a PM would understand — what changes for users.
- `temporary: true` for release flags; `false` for kill switches and long-lived config.
- Multivariate / remote config: pass `variations`; the first one is the control/off value.

## 3. Wrap the code
Keep the existing behaviour as the fallback path. Use the SDK already in the project; if none,
call `detect_project` (or run `npx rolloutlab detect --json`) and install the SDK it recommends with the
package manager it reports, in each project it lists. If that SDK isn't released yet, call the SDK API it
points to instead of guessing a package name. If neither the tool nor the command is available, read the
repo's manifest files (package.json, pubspec.yaml, pyproject.toml, go.mod, Gemfile, *.csproj…) and use the
matching section below. Ask before touching a project you're unsure about.
Read the SDK key the way the app already loads secrets (its config, secret manager or environment); never
hardcode a key or paste one into the chat. For TypeScript/JavaScript that's `@rolloutlab/js`. Server code uses a server key and local evaluation;
browser/mobile code uses a client key.

```ts
import { createClient } from "@rolloutlab/js";
export const flags = createClient({ sdkKey }); // sdkKey from the app's secret config

if (flags.isEnabled("checkout.one-page", { key: user.id, plan: user.plan })) {
  return renderOnePageCheckout();
}
return renderClassicCheckout();
```

**Flutter or Dart** (`pubspec.yaml` in the project): `flutter pub add rolloutlab` (or `dart pub add`).
Flutter apps use a client key and a default context; Dart servers use a server key and pass a context per call.
Wrap widgets that read flags in a `StreamBuilder` on `flags.changes` so they rebuild when targeting changes.

```dart
import 'package:rolloutlab/rolloutlab.dart';
final flags = RolloutlabClient(sdkKey: 'rl_cli_…', context: {'key': userId});

if (flags.isEnabled('checkout.one-page')) return const OnePageCheckout();
return const ClassicCheckout();
```

Other reads: `boolVariation`, `stringVariation`, `numberVariation`, `jsonVariation`, `detail`. Docs: https://rolloutlab.dev/docs/flutter/

**Ruby** (`Gemfile` in the project): `bundle add rolloutlab`. Use a server key and pass a context per call.
In Rails, configure the shared client in `config/initializers/rolloutlab.rb`; it restarts its poller after fork
and flushes events at exit.

```ruby
Rolloutlab.configure { |c| c.sdk_key = server_key } # from the app's secret config

if Rolloutlab.enabled?("checkout.one-page", context: { key: user.id.to_s, plan: user.plan })
  render :one_page
else
  render :classic
end
```

Other reads: `bool`, `string`, `number`, `json`, `variation`, `detail`; `track(metric, value, context:)`. Docs: https://rolloutlab.dev/docs/ruby/
**Go** (`go.mod` in the project): `go get rolloutlab.dev/go`. Create one client
with a server key at startup, share it across goroutines, pass a context per call and `defer flags.Close()`.

```go
import rolloutlab "rolloutlab.dev/go"

flags, err := rolloutlab.New(ctx, rolloutlab.Options{SDKKey: cfg.ServerKey})
if err != nil { return err }
defer flags.Close()

user := rolloutlab.EvalContext{"key": u.ID, "plan": u.Plan}
if flags.IsEnabled("checkout.one-page", user) { return renderOnePage(w, r) }
return renderClassic(w, r)
```

Other reads: `Bool`, `String`, `Number`, `JSON`, `Detail`, and `rolloutlab.Variation[T]` for any type (decodes JSON
flags into structs). In HTTP servers, store the context with `rolloutlab.NewContext` in middleware and read it with
`rolloutlab.FromContext`. Docs: https://rolloutlab.dev/docs/go/
**PHP** (`composer.json` in the project): `composer require rolloutlab/rolloutlab` (coming soon to Packagist).
Use a server key and pass a context per read. Laravel auto-registers the `RolloutLab` facade (`ROLLOUTLAB_SERVER_KEY`
in `.env`); Symfony registers `RolloutLab\Symfony\RolloutLabBundle` and autowires `RolloutLab\Client`.

```php
use RolloutLab\Client;
$flags = new Client($serverKey); // from the app's secret config

if ($flags->isEnabled('checkout.one-page', ['key' => (string) $user->id, 'plan' => $user->plan])) {
    return renderOnePageCheckout();
}
return renderClassicCheckout();
```

Other reads: `bool`, `string`, `number`, `json`, `detail`. Docs: https://rolloutlab.dev/docs/php/

**Python** (`pyproject.toml` or `requirements.txt`): `pip install rolloutlab` (or `uv add`, `poetry add`).
Use a server key and pass a context per call. Create one client per process; asyncio apps (FastAPI)
use `AsyncRolloutlabClient` with `await flags.ready()` at startup and `await flags.close()` at shutdown.

```python
from rolloutlab import RolloutlabClient
flags = RolloutlabClient(settings.ROLLOUTLAB_SERVER_KEY)  # from the app's secret config

if flags.is_enabled("checkout.one-page", {"key": user.id, "plan": user.plan}):
    return one_page_checkout()
return classic_checkout()
```

Other reads: `bool_variation`, `string_variation`, `number_variation`, `json_variation`, `detail`. Docs: https://rolloutlab.dev/docs/python/

**Swift** (`Package.swift`, `*.xcodeproj` or `Podfile`): add the `RolloutLab` Swift package
(Swift Package Manager, product `RolloutLab`) once it's released; until then use the SDK API.
iOS and macOS apps use a client key and a default context; Vapor servers use a server key and pass a context per call.
In SwiftUI, wrap the client in `RolloutLabFlags` (an `ObservableObject`) so views update when targeting changes.

```swift
import RolloutLab
let flags = RolloutLabClient(sdkKey: "rl_cli_…", context: ["key": .string(userID)], cache: UserDefaultsFlagCache())

if flags.isEnabled("checkout.one-page") { OnePageCheckout() } else { ClassicCheckout() }
```

Other reads: `bool`, `string`, `number`, `int`, `json`, `decode`, `detail` (each takes `default:`). Docs: https://rolloutlab.dev/docs/swift/

**C# / .NET** (`*.csproj` in the project): `dotnet add package RolloutLab`; for ASP.NET Core and worker services also
`dotnet add package RolloutLab.Extensions.Hosting` and register it once with `builder.Services.AddRolloutLab(...)`,
then inject `IRolloutLabClient`. Servers use a server key and pass a context per call; MAUI/WPF/Unity apps use a
client key and a default `Context`.

```csharp
builder.Services.AddRolloutLab(o => o.SdkKey = builder.Configuration["RolloutLab:ServerKey"]!);

// in a handler or service that takes IRolloutLabClient flags
var user = new EvalContext(userId) { ["plan"] = plan };
if (flags.IsEnabled("checkout.one-page", user)) return OnePageCheckout();
return ClassicCheckout();
```

Other reads: `Bool`, `String`, `Number`, `Json<T>`, `Variation<T>`, `Detail`. Docs: https://rolloutlab.dev/docs/dotnet/

**Java or Kotlin server** (`build.gradle(.kts)` or `pom.xml`, not Android): add `dev.rolloutlab:rolloutlab-java`
(Spring Boot: `dev.rolloutlab:rolloutlab-spring-boot-starter` plus a `rolloutlab.sdk-key` property
in `application.yml`, then inject `RolloutlabClient`). Use a server key, one client per process, a context per call.

```java
RolloutlabClient flags = new RolloutlabClient(serverKey); // from the app's secret config
EvalContext ctx = EvalContext.builder(user.getId()).set("plan", user.getPlan()).build();
if (flags.isEnabled("checkout.one-page", ctx)) return onePageCheckout();
return classicCheckout();
```

Other reads: `boolVariation`, `stringVariation`, `numberVariation`, `jsonVariation`, `detail`. Call `close()` on
shutdown. Docs: https://rolloutlab.dev/docs/java/

**Android in Kotlin** (`com.android.application` in `build.gradle(.kts)`): add `implementation("dev.rolloutlab:rolloutlab-android:0.1.0")`
(coming soon to Maven Central) and the `INTERNET` permission. Create one client in the `Application` with a client key, a
`SharedPreferencesFlagCache` and `bindToLifecycle(this)`. In Compose, collect `flags.state(key, fallback)`.

```kotlin
val flags = RolloutlabClient(sdkKey = BuildConfig.ROLLOUTLAB_CLIENT_KEY, context = context(userId), cache = SharedPreferencesFlagCache(this))
flags.bindToLifecycle(this)

val onePage by flags.state("checkout.one-page", false).collectAsState()
```

Other reads: `bool`, `string`, `number`, `int`, `json`, `detail`; `identify(context)` after sign-in. Docs: https://rolloutlab.dev/docs/android/

**Rust** (`Cargo.toml` in the project): the `rolloutlab` crate (coming soon to crates.io; `cargo add rolloutlab` once
`detect_project` reports it released). Servers use a server key, create one `Client` at startup (it's `Clone`, keep it in
Axum/Actix state) and pass a `Context` per call. Call `flags.close().await` on shutdown to send queued events.

```rust
use rolloutlab::{Client, Context};
let flags = Client::builder(std::env::var("ROLLOUTLAB_SERVER_KEY")?).build()?;
flags.ready().await;

let user = Context::new(&user_id).with("plan", plan);
if flags.is_enabled("checkout.one-page", &user) { return one_page_checkout(); }
classic_checkout()
```

Other reads: `bool`, `string`, `number`, `json::<T>` (serde), `variation`, `detail`. Docs: https://rolloutlab.dev/docs/rust/

Rules: read the flag once per request/render, pass a stable `key` (user or account id), and
include attributes you might target on (plan, country, appVersion, email domain). Never put PII
you don't need into the context. Add tests for both paths.

## 4. Roll out
1. `set_rollout` development → `percentage: 100`. Verify with `explain_flag`.
2. staging → 100%.
3. production → 1% → 10% → 50% → 100%, with a `reason` each time. Between steps, check errors
   and key metrics with the user (or their monitoring tools if connected).
4. To target first: `upsert_targeting_rule` (e.g. `email endsWith @company.com` → `on`) before
   opening the percentage.

Before your first change, call `get_agent_policy`. It says what this org lets agents do, in which
environments, the biggest rollout step you may take without a person, and the team's instructions
for agents. Follow those instructions. A `403 agent_policy` or `429 agent_daily_cap` means the
org's settings don't allow the change: tell the user and don't retry.

Production is usually **protected**. Your change comes back as `pending_approval` with a change
request id. Tell the user plainly: "Change request cr_… is waiting for your approval
(`npx rolloutlab approve cr_…` or the dashboard)." Don't retry or try to work around it.

## 5. Something's wrong
`toggle_flag` with `enabled: false` in the affected environment is the kill switch — it takes
effect within the SDK's polling interval, no deploy needed. Then investigate with `explain_flag`
and `get_audit_log`.
