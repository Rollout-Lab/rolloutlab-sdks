// Package rolloutlab is the Go SDK for Rollout Lab feature flags (https://rolloutlab.dev).
//
// Create one Client per process with a server key and share it. In the default local mode
// it downloads your flag rules, keeps them fresh in the background and evaluates every flag
// read in memory, so reads take microseconds and keep working if the API is unreachable.
//
//	client, err := rolloutlab.New(ctx, rolloutlab.Options{SDKKey: os.Getenv("ROLLOUTLAB_SERVER_KEY")})
//	if err != nil {
//		log.Fatal(err)
//	}
//	defer client.Close()
//	_ = client.Ready(ctx) // optional: wait for the first fetch
//
//	user := rolloutlab.EvalContext{"key": "user-123", "plan": "pro"}
//	if client.IsEnabled("checkout.one-page", user) {
//		// new checkout
//	}
//	layout := client.String("checkout.layout", "classic", user)
//	limit := rolloutlab.Variation(client, "api.rate-limit", 100, user)
//
// Flag reads never return errors: when a flag is missing, not loaded yet, or of the wrong
// type they return the fallback, and Detail reports why. Bucketing matches every other
// Rollout Lab SDK, so a user gets the same variation in Go, JavaScript, Dart and the rest.
package rolloutlab
