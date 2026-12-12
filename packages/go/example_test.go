package rolloutlab_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"

	rolloutlab "rolloutlab.dev/go"
)

// roundTrip answers the SDK API in place of the network, so the examples run offline.
type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func offline(flags string) *http.Client {
	return &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		body, status := `{"flags":`+flags+`}`, 200
		if !strings.HasSuffix(r.URL.Path, "/sdk/v1/flags") {
			body, status = "", 202
		}
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}
}

const exampleFlags = `[{"key":"checkout.layout","kind":"string",
  "variations":[{"key":"classic","value":"classic"},{"key":"one-page","value":"one-page"}],
  "config":{"enabled":true,"offVariation":"classic",
    "rules":[{"id":"paid-plans","clauses":[{"attribute":"plan","op":"in","values":["pro","team"]}],"serve":{"variation":"one-page"}}],
    "fallthrough":{"variation":"classic"}}}]`

func Example() {
	ctx := context.Background()
	flags, err := rolloutlab.New(ctx, rolloutlab.Options{
		SDKKey:     "rl_srv_example",
		HTTPClient: offline(exampleFlags), // leave out in your app
	})
	if err != nil {
		panic(err)
	}
	defer flags.Close()
	_ = flags.Ready(ctx)

	pro := rolloutlab.EvalContext{"key": "user-ben", "plan": "pro"}
	free := rolloutlab.EvalContext{"key": "user-ana", "plan": "free"}
	fmt.Println(flags.String("checkout.layout", "classic", pro))
	fmt.Println(flags.String("checkout.layout", "classic", free))
	fmt.Println(flags.Detail("checkout.layout", "classic", pro).Reason)
	// Output:
	// one-page
	// classic
	// RULE_MATCH paid-plans
}

func ExampleNewContext() {
	flags, _ := rolloutlab.New(context.Background(), rolloutlab.Options{SDKKey: "rl_srv_example", HTTPClient: offline(exampleFlags)})
	defer flags.Close()
	_ = flags.Ready(context.Background())

	// Middleware resolves the user once per request...
	withUser := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			user := rolloutlab.EvalContext{"key": r.Header.Get("X-User-ID"), "plan": r.Header.Get("X-Plan")}
			next.ServeHTTP(w, r.WithContext(rolloutlab.NewContext(r.Context(), user)))
		})
	}
	// ...and handlers read flags for that user.
	checkout := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		layout := flags.String("checkout.layout", "classic", rolloutlab.FromContext(r.Context()))
		fmt.Fprintln(w, "layout:", layout)
	})

	req, _ := http.NewRequest("GET", "/checkout", nil)
	req.Header.Set("X-User-ID", "user-ben")
	req.Header.Set("X-Plan", "team")
	rec := &recorder{}
	withUser(checkout).ServeHTTP(rec, req)
	fmt.Print(rec.String())
	// Output: layout: one-page
}

type recorder struct{ strings.Builder }

func (r *recorder) Header() http.Header { return http.Header{} }
func (r *recorder) WriteHeader(int)     {}

func ExampleVariation() {
	flags, _ := rolloutlab.New(context.Background(), rolloutlab.Options{SDKKey: "rl_srv_example", HTTPClient: offline(`[
	  {"key":"checkout.config","kind":"json","variations":[{"key":"a","value":{"steps":1,"express":true}},{"key":"b","value":{}}],
	   "config":{"enabled":true,"offVariation":"b","fallthrough":{"variation":"a"}}}]`)})
	defer flags.Close()
	_ = flags.Ready(context.Background())

	type CheckoutConfig struct {
		Steps   int  `json:"steps"`
		Express bool `json:"express"`
	}
	cfg := rolloutlab.Variation(flags, "checkout.config", CheckoutConfig{Steps: 3}, rolloutlab.EvalContext{"key": "u1"})
	fmt.Printf("%+v\n", cfg)
	// Output: {Steps:1 Express:true}
}
