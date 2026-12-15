# rolloutlab

Feature flags and experiments for Rust servers, from [Rollout Lab](https://rolloutlab.dev).

- **Local evaluation.** With a server key the client downloads your ruleset and evaluates flags in your process:
  reads take microseconds and keep working if the API is unreachable. It polls for changes with ETags.
- **Same answers everywhere.** Targeting and percentage rollouts give the same result as every other Rollout Lab
  SDK, checked against a shared test suite.
- **Typed reads that never fail.** `bool`, `string`, `number`, `json::<T>` (serde) and `detail` always return a value:
  your fallback when anything is wrong, with the reason in `detail`.
- **Experiments.** Exposures and `track()` events are batched and sent in the background.
- **Share it anywhere.** `Client` is `Clone + Send + Sync`; put it in your Axum or Actix state.

```toml
[dependencies]
rolloutlab = "0.1"
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

```rust,no_run
use rolloutlab::{Client, Context};

#[tokio::main]
async fn main() -> Result<(), rolloutlab::Error> {
    let flags = Client::builder(std::env::var("ROLLOUTLAB_SERVER_KEY").unwrap()).build()?;
    flags.ready().await;

    let user = Context::new("user-8812").with("plan", "pro").with("country", "DE");
    if flags.is_enabled("checkout.one-page", &user) {
        // new code path
    }
    let layout = flags.string("checkout.layout", "classic", &user);
    let why = flags.detail("checkout.layout", "classic", &user).reason; // RULE_MATCH, FALLTHROUGH, …
    flags.track("checkout.completed", Some(49.0), &user);

    flags.close().await; // send queued events, stop polling
    Ok(())
}
```

## Features

| Feature | Default | What it adds |
| --- | --- | --- |
| `reqwest` | yes | The default HTTP transport (reqwest with rustls, no OpenSSL). Implies `client`. |
| `client` | yes | The polling `Client` on Tokio. Without `reqwest`, bring your own `Transport`. |

With `default-features = false` the crate is just the evaluation engine (`evaluate`, `hash32`, `bucket`), which builds
for `wasm32-unknown-unknown`.

## Docs

Guide with Axum, contexts, events, options and testing: [rolloutlab.dev/docs/rust](https://rolloutlab.dev/docs/rust/).
Every Rollout Lab SDK follows the same behaviour: see [rolloutlab.dev/docs/sdk](https://rolloutlab.dev/docs/sdk/) for
keys, contexts, modes and troubleshooting.
