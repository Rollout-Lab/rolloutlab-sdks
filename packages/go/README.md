# Rollout Lab Go SDK

Feature flags, percentage rollouts and experiments for Go servers, from [Rollout Lab](https://rolloutlab.dev).

- Evaluates flags in memory: reads take microseconds and keep working if the API is unreachable.
- The same answer as every other Rollout Lab SDK for the same flag and user, tested against shared cases.
- Safe for concurrent use. Standard library only. Go 1.21 or later.

```sh
go get rolloutlab.dev/go
```

## Quick start

```go
package main

import (
	"context"
	"log"
	"os"

	rolloutlab "rolloutlab.dev/go"
)

func main() {
	ctx := context.Background()
	flags, err := rolloutlab.New(ctx, rolloutlab.Options{SDKKey: os.Getenv("ROLLOUTLAB_SERVER_KEY")})
	if err != nil {
		log.Fatal(err)
	}
	defer flags.Close() // sends queued events
	_ = flags.Ready(ctx) // waits for the first fetch; flags serve fallbacks until then

	user := rolloutlab.EvalContext{"key": "user-123", "plan": "pro", "country": "DE"}

	if flags.IsEnabled("checkout.one-page", user) {
		// new checkout
	}
	layout := flags.String("checkout.layout", "classic", user)
	limit := rolloutlab.Variation(flags, "api.rate-limit", 100, user) // any number type
	d := flags.Detail("checkout.layout", "classic", user)            // value, variation and reason
	flags.TrackValue("checkout.completed", 49, user)                  // for experiments
	_, _, _ = layout, limit, d
}
```

Flag reads never return errors. If a flag is missing, not loaded yet or of the wrong type, you get the fallback, and
`Detail` tells you why.

## Docs

[rolloutlab.dev/docs/go](https://rolloutlab.dev/docs/go/) covers server and client keys, HTTP middleware, typed JSON
flags, events, testing and shutdown.

## Development

```sh
go test -race ./...
```

The tests include the cross-language cases in `../dart/test/fixtures/sdk_cases.json`, generated from
`@rolloutlab/core`. Every Rollout Lab SDK must pass them.

## License

MIT
