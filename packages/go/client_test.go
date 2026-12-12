package rolloutlab

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const rulesetJSON = `{"flags":[
 {"key":"new-checkout","kind":"boolean","variations":[{"key":"on","value":true},{"key":"off","value":false}],
  "config":{"enabled":true,"offVariation":"off","targets":{"on":["vip"]},
   "rules":[{"id":"pro","clauses":[{"attribute":"plan","op":"in","values":["pro"]}],"serve":{"variation":"on"}}],
   "fallthrough":{"variation":"off"},"version":3}},
 {"key":"layout","kind":"string","variations":[{"key":"a","value":"classic"},{"key":"b","value":"one-page"}],
  "config":{"enabled":true,"offVariation":"a","fallthrough":{"rollout":[{"variation":"a","weight":50},{"variation":"b","weight":50}]},"version":1}},
 {"key":"limit","kind":"number","variations":[{"key":"low","value":10},{"key":"high","value":250}],
  "config":{"enabled":true,"offVariation":"low","fallthrough":{"variation":"high"}}},
 {"key":"theme","kind":"json","variations":[{"key":"x","value":{"color":"teal","size":3}},{"key":"y","value":{}}],
  "config":{"enabled":true,"offVariation":"y","fallthrough":{"variation":"x"}}}
]}`

type fakeAPI struct {
	mu      sync.Mutex
	srv     *httptest.Server
	flags   string
	gets    int32
	events  []map[string]any
	headers http.Header
	evalCtx map[string]any
}

func newFakeAPI(t *testing.T) *fakeAPI {
	f := &fakeAPI{flags: rulesetJSON}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.headers = r.Header.Clone()
		switch r.URL.Path {
		case "/sdk/v1/flags":
			atomic.AddInt32(&f.gets, 1)
			if r.Header.Get("if-none-match") == `"v1"` && f.flags == rulesetJSON {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("etag", `"v1"`)
			_, _ = io.WriteString(w, f.flags)
		case "/sdk/v1/evaluate":
			var body struct {
				Context map[string]any `json:"context"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.evalCtx = body.Context
			_, _ = io.WriteString(w, `{"results":{"new-checkout":{"flagKey":"new-checkout","value":true,"variation":"on","reason":{"kind":"RULE_MATCH","ruleId":"pro","inRollout":false}},
			  "missing-variation":{"flagKey":"missing-variation","value":"x","variation":null,"reason":{"kind":"ERROR","errorKind":"MALFORMED_FLAG"}}}}`)
		case "/sdk/v1/events":
			var body struct {
				Events []map[string]any `json:"events"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.events = append(f.events, body.Events...)
			w.WriteHeader(http.StatusAccepted)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeAPI) client(t *testing.T, opts Options) *Client {
	t.Helper()
	if opts.SDKKey == "" {
		opts.SDKKey = "rl_srv_test"
	}
	opts.BaseURL = f.srv.URL + "/"
	if opts.PollInterval == 0 {
		opts.PollInterval = -1
	}
	if opts.FlushInterval == 0 {
		opts.FlushInterval = -1
	}
	c, err := New(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	if err := c.Ready(context.Background()); err != nil {
		t.Fatal(err)
	}
	return c
}

func TestLocalEvaluation(t *testing.T) {
	api := newFakeAPI(t)
	c := api.client(t, Options{})
	pro := EvalContext{"key": "u1", "plan": "pro"}
	free := EvalContext{"key": "u2", "plan": "free"}

	if !c.IsEnabled("new-checkout", pro) || c.IsEnabled("new-checkout", free) {
		t.Fatal("rule targeting")
	}
	if !c.IsEnabled("new-checkout", EvalContext{"key": "vip"}) {
		t.Fatal("individual target")
	}
	if d := c.Detail("new-checkout", false, pro); d.Reason.Kind != ReasonRuleMatch || d.Reason.RuleID != "pro" || d.Variation != "on" || d.Version != 3 {
		t.Fatalf("detail: %+v", d)
	}
	if got := c.Number("limit", 1, pro); got != 250 {
		t.Fatalf("Number = %v", got)
	}
	if got := Variation(c, "limit", 1, pro); got != 250 {
		t.Fatalf("Variation[int] = %v", got)
	}
	type theme struct {
		Color string `json:"color"`
		Size  int    `json:"size"`
	}
	if got := Variation(c, "theme", theme{}, pro); got != (theme{"teal", 3}) {
		t.Fatalf("Variation[struct] = %+v", got)
	}
	if got := c.JSON("theme", map[string]any{}, pro).(map[string]any); got["color"] != "teal" {
		t.Fatalf("JSON = %v", got)
	}
	// Bucketing is deterministic.
	first := c.String("layout", "x", EvalContext{"key": "user-42"})
	for i := 0; i < 20; i++ {
		if c.String("layout", "x", EvalContext{"key": "user-42"}) != first {
			t.Fatal("rollout not stable")
		}
	}
	all := c.All(pro)
	if len(all) != 4 || all["new-checkout"] != true {
		t.Fatalf("All = %v", all)
	}
	if h := api.headers; h.Get("x-rolloutlab-key") != "rl_srv_test" || h.Get("user-agent") != "rolloutlab-go/"+Version {
		t.Fatalf("headers %v", h)
	}
}

func TestFallbacks(t *testing.T) {
	api := newFakeAPI(t)
	c := api.client(t, Options{Bootstrap: map[string]any{"boot": "from-ssr"}})
	u := EvalContext{"key": "u1"}

	if d := c.Detail("nope", "fb", u); d.Value != "fb" || d.Reason.ErrorKind != ErrorFlagNotFound || d.FlagKey != "nope" {
		t.Fatalf("missing flag: %+v", d)
	}
	if got := c.String("boot", "fb", u); got != "from-ssr" {
		t.Fatalf("bootstrap = %q", got)
	}
	if d := c.Detail("limit", "not a number", u); d.Value != "not a number" || d.Reason.ErrorKind != ErrorWrongType {
		t.Fatalf("wrong type: %+v", d)
	}
	if got := c.Bool("limit", true, u); !got {
		t.Fatal("Bool on a number flag must return the fallback")
	}
	// Local mode with no context at all.
	if d := c.Detail("new-checkout", true); d.Value != true || d.Reason.Kind != ReasonError {
		t.Fatalf("no context: %+v", d)
	}
}

func TestGoValuesInContext(t *testing.T) {
	flag, err := ParseFlag([]byte(`{"key":"f","variations":[{"key":"a","value":1},{"key":"b","value":2}],
	  "config":{"enabled":true,"offVariation":"a","fallthrough":{"variation":"a"},
	  "rules":[{"id":"r","clauses":[{"attribute":"age","op":"gte","values":[18]},{"attribute":"roles","op":"in","values":["admin"]},{"attribute":"org.tier","op":"in","values":["gold"]}],"serve":{"variation":"b"}}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	type org struct {
		Tier string `json:"tier"`
	}
	ctx := EvalContext{"key": 7, "age": int64(21), "roles": []string{"dev", "admin"}, "org": org{"gold"}}
	if r := Evaluate(flag, ctx, nil); r.Variation != "b" {
		t.Fatalf("got %+v", r)
	}
}

func TestEvents(t *testing.T) {
	api := newFakeAPI(t)
	c := api.client(t, Options{})
	u := EvalContext{"key": "u1", "plan": "pro"}
	for i := 0; i < 3; i++ {
		c.IsEnabled("new-checkout", u)
	}
	c.String("layout", "x", u)
	c.TrackValue("checkout.completed", 49, u)
	c.Track("signup", u)
	if err := c.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	api.mu.Lock()
	defer api.mu.Unlock()
	count := map[string]int{}
	for _, e := range api.events {
		count[e["type"].(string)]++
		switch {
		case e["type"] == "track" && e["metric"] == "checkout.completed" && e["value"] != 49.0:
			t.Fatalf("track value: %v", e)
		case e["type"] == "track" && e["metric"] == "signup" && e["value"] != nil:
			t.Fatalf("track without value: %v", e)
		case e["type"] == "summary" && e["flagKey"] == "new-checkout" && e["value"] != 3.0:
			t.Fatalf("summary: %v", e)
		case e["type"] == "exposure" && e["flagKey"] != "layout":
			t.Fatalf("only rollouts are exposures: %v", e)
		}
	}
	want := map[string]int{"evaluation": 1, "exposure": 1, "track": 2, "summary": 2}
	for k, n := range want {
		if count[k] != n {
			t.Fatalf("event counts %v, want %v", count, want)
		}
	}
}

func TestEventsRequeueOnFailure(t *testing.T) {
	var fail atomic.Bool
	fail.Store(true)
	var got atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/sdk/v1/flags" {
			_, _ = io.WriteString(w, `{"flags":[]}`)
			return
		}
		if fail.Load() {
			w.WriteHeader(500)
			return
		}
		var body struct{ Events []any }
		_ = json.NewDecoder(r.Body).Decode(&body)
		got.Add(int32(len(body.Events)))
	}))
	defer srv.Close()
	c, _ := New(context.Background(), Options{SDKKey: "rl_srv_x", BaseURL: srv.URL, PollInterval: -1, FlushInterval: -1})
	_ = c.Ready(context.Background())
	c.Track("m", EvalContext{"key": "u"})
	if err := c.Flush(context.Background()); err == nil {
		t.Fatal("want error")
	}
	fail.Store(false)
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if got.Load() != 1 {
		t.Fatalf("delivered %d events after retry", got.Load())
	}
}

func TestPollingETagAndChanges(t *testing.T) {
	api := newFakeAPI(t)
	c := api.client(t, Options{PollInterval: 20 * time.Millisecond})
	changes := make(chan []string, 10)
	remove := c.OnChange(func(keys []string) { changes <- keys })
	defer remove()

	time.Sleep(70 * time.Millisecond) // a few 304s
	select {
	case k := <-changes:
		t.Fatalf("unexpected change %v", k)
	default:
	}
	api.mu.Lock()
	api.flags = `{"flags":[{"key":"new-checkout","kind":"boolean","variations":[{"key":"on","value":true},{"key":"off","value":false}],
	  "config":{"enabled":true,"offVariation":"off","fallthrough":{"variation":"on"},"version":4}}]}`
	api.mu.Unlock()
	select {
	case k := <-changes:
		if len(k) != 1 || k[0] != "new-checkout" {
			t.Fatalf("changed %v", k)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no change event")
	}
	if !c.IsEnabled("new-checkout", EvalContext{"key": "anyone"}) {
		t.Fatal("new ruleset not applied")
	}
	if atomic.LoadInt32(&api.gets) < 3 {
		t.Fatal("polling did not run")
	}
}

func TestRemoteMode(t *testing.T) {
	api := newFakeAPI(t)
	c := api.client(t, Options{SDKKey: "rl_cli_test", Context: EvalContext{"key": "u1", "plan": "pro", "n": 5}})
	if !c.IsEnabled("new-checkout") {
		t.Fatal("remote value")
	}
	if api.evalCtx["plan"] != "pro" || api.evalCtx["n"] != 5.0 {
		t.Fatalf("sent context %v", api.evalCtx)
	}
	if d := c.Detail("missing-variation", "fb"); d.Value != "x" || d.Variation != "" {
		// the API's own error result is passed through
		t.Fatalf("remote error: %+v", d)
	}
	if d := c.Detail("unknown", "fb"); d.Value != "fb" || d.Reason.ErrorKind != ErrorFlagNotFound {
		t.Fatalf("unknown: %+v", d)
	}
	if err := c.Identify(context.Background(), EvalContext{"key": "u2"}); err != nil {
		t.Fatal(err)
	}
	if api.evalCtx["key"] != "u2" {
		t.Fatal("identify did not re-fetch")
	}
}

func TestReadyReportsFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }))
	defer srv.Close()
	var reported atomic.Int32
	c, _ := New(context.Background(), Options{SDKKey: "rl_srv_bad", BaseURL: srv.URL, PollInterval: -1, FlushInterval: -1,
		OnError: func(error) { reported.Add(1) }})
	defer c.Close()
	if err := c.Ready(context.Background()); err == nil {
		t.Fatal("want error")
	}
	if reported.Load() != 1 {
		t.Fatal("OnError not called")
	}
	if c.Bool("anything", true, EvalContext{"key": "u"}) != true {
		t.Fatal("fallback after failed fetch")
	}
}

func TestContextCancelStopsBackgroundWork(t *testing.T) {
	api := newFakeAPI(t)
	ctx, cancel := context.WithCancel(context.Background())
	c, _ := New(ctx, Options{SDKKey: "rl_srv_x", BaseURL: api.srv.URL, PollInterval: 10 * time.Millisecond, FlushInterval: -1})
	_ = c.Ready(context.Background())
	cancel()
	select {
	case <-c.done:
	case <-time.After(2 * time.Second):
		t.Fatal("background goroutine still running")
	}
	n := atomic.LoadInt32(&api.gets)
	time.Sleep(40 * time.Millisecond)
	if atomic.LoadInt32(&api.gets) != n {
		t.Fatal("still polling after cancel")
	}
	_ = c.Close()
}

func TestConcurrentUse(t *testing.T) {
	api := newFakeAPI(t)
	c := api.client(t, Options{PollInterval: time.Millisecond, FlushInterval: 2 * time.Millisecond})
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 300; i++ {
				u := EvalContext{"key": g*1000 + i, "plan": "pro"}
				c.IsEnabled("new-checkout", u)
				c.String("layout", "x", u)
				c.All(u)
				c.Track("m", u)
			}
		}(g)
	}
	wg.Wait()
}

func TestNewValidates(t *testing.T) {
	if _, err := New(context.Background(), Options{}); err == nil {
		t.Fatal("empty key must fail")
	}
	if _, err := New(context.Background(), Options{SDKKey: "k", Mode: "weird"}); err == nil {
		t.Fatal("bad mode must fail")
	}
}

func TestFromContext(t *testing.T) {
	ec := EvalContext{"key": "u"}
	if got := FromContext(NewContext(context.Background(), ec)); got["key"] != "u" {
		t.Fatal("round trip")
	}
	if FromContext(context.Background()) != nil {
		t.Fatal("empty")
	}
}

func TestJSNumberToString(t *testing.T) {
	for in, want := range map[float64]string{
		0: "0", 1: "1", -1.5: "-1.5", 100: "100", 123.456: "123.456", 1e21: "1e+21", 1e20: "100000000000000000000",
		0.000001: "0.000001", 1e-7: "1e-7", 1.5e-10: "1.5e-10", 2.5e300: "2.5e+300", 0.30000000000000004: "0.30000000000000004",
		math.Inf(1): "Infinity", math.MaxInt64: "9223372036854776000",
	} {
		if got := jsNumberToString(in); got != want {
			t.Errorf("jsNumberToString(%v) = %q, want %q", in, got, want)
		}
	}
	if !math.IsNaN(jsNumber("12px")) || jsNumber(" 0x1F ") != 31 || jsNumber("") != 0 || jsNumber("1e3") != 1000 || jsNumber("-Infinity") != math.Inf(-1) {
		t.Error("jsNumber")
	}
}

func TestTargetOrderFromJSON(t *testing.T) {
	// "b" comes first in the document, so it wins for a key listed under both.
	f, _ := ParseFlag([]byte(`{"key":"f","variations":[{"key":"a","value":"A"},{"key":"b","value":"B"}],
	  "config":{"enabled":true,"offVariation":"a","targets":{"b":["u"],"a":["u"]},"fallthrough":{"variation":"a"}}}`))
	if r := Evaluate(f, EvalContext{"key": "u"}, nil); r.Value != "B" {
		t.Fatalf("got %v", r.Value)
	}
}
