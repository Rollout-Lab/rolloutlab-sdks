# Rollout Lab for Ruby

Feature flags, percentage rollouts and A/B/n experiments from [Rollout Lab](https://rolloutlab.dev), for Rails,
Sinatra, Sidekiq and any other Ruby 3.1+ app.

- Evaluates flags in your process with a server key: no network call per read, and it keeps serving the last flags
  if Rollout Lab is unreachable.
- Thread-safe. Polls in a background thread that never keeps the process alive, and restarts it after fork
  (Puma, Unicorn, Sidekiq Swarm).
- Same answers as every other Rollout Lab SDK: evaluation and bucketing are tested against shared cases.
- No dependencies outside the Ruby standard library.

## Install

```sh
bundle add rolloutlab
```

## Rails

```ruby
# config/initializers/rolloutlab.rb
Rolloutlab.configure do |config|
  config.sdk_key = ENV.fetch("ROLLOUTLAB_SERVER_KEY")
end
```

```ruby
if Rolloutlab.enabled?("checkout.one-page", context: { key: current_user.id.to_s, plan: current_user.plan })
  render :one_page
else
  render :classic
end
```

The shared client starts on first use and sends queued events when the process exits.

## Anywhere else

```ruby
require "rolloutlab"

flags = Rolloutlab::Client.new(sdk_key: ENV.fetch("ROLLOUTLAB_SERVER_KEY"))
flags.ready(timeout: 5)

user = { key: "user-ben", plan: "pro", country: "DE" }
flags.enabled?("beta.dashboard", context: user)                   # true or false
flags.string("checkout.layout", "classic", context: user)         # "one-page"
flags.detail("checkout.layout", "classic", context: user).reason  # RULE_MATCH paid-plans
flags.track("checkout.completed", 49, context: user)              # for experiments

flags.close # send queued events, stop polling
```

Reads never raise. On any problem they return your fallback, and `detail` says why.

Full docs: https://rolloutlab.dev/docs/ruby/

## Develop

```sh
rake test
```

The shared cases in `sdk_cases.json` are generated from `@rolloutlab/core`, so every Rollout Lab SDK is checked against the same answers.

## License

MIT. See [LICENSE](LICENSE).
