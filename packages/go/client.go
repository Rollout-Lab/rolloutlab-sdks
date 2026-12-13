package rolloutlab

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"time"
)

// Version is this SDK's version, sent in the User-Agent header.
const Version = "0.1.0"

// DefaultBaseURL is the hosted Rollout Lab API.
const DefaultBaseURL = "https://api.rolloutlab.dev"

// Mode says how the client evaluates flags.
type Mode string

const (
	// ModeLocal downloads the ruleset and evaluates in-process: no network call per flag
	// read, and it keeps working if the API is unreachable. Needs a server key (rl_srv_…).
	ModeLocal Mode = "local"
	// ModeRemote asks the API to evaluate for the default context; rules never leave the
	// server. For client keys (rl_cli_…) in apps users can inspect.
	ModeRemote Mode = "remote"
)

// Options configures a Client. Only SDKKey is required.
type Options struct {
	// SDKKey is a server key (rl_srv_…) for local evaluation, or a client key (rl_cli_…).
	SDKKey string
	// BaseURL defaults to DefaultBaseURL.
	BaseURL string
	// Mode defaults to ModeLocal for rl_srv_ keys and ModeRemote otherwise.
	Mode Mode
	// Context is the default evaluation context. Servers usually pass one per call instead.
	Context EvalContext
	// PollInterval is how often to refresh flags. Default 30s; a negative value turns polling off.
	PollInterval time.Duration
	// FlushInterval is how often to send exposure and track events. Default 5s; negative turns it off.
	FlushInterval time.Duration
	// Bootstrap holds values served before the first fetch completes, and for flags that error.
	Bootstrap map[string]any
	// ExposeAll sends an exposure for every evaluation, not only rollouts and experiments.
	ExposeAll bool
	// HTTPClient defaults to a client with a 10 second timeout.
	HTTPClient *http.Client
	// OnError is called with network and parsing errors from background work. Flag reads never fail.
	OnError func(error)
}

type event struct {
	Type       string   `json:"type"`
	ContextKey string   `json:"contextKey"`
	FlagKey    string   `json:"flagKey,omitempty"`
	Variation  string   `json:"variation,omitempty"`
	Metric     string   `json:"metric,omitempty"`
	Value      *float64 `json:"value,omitempty"`
	TS         int64    `json:"ts"`
}

// Client reads feature flags. Create one per process with New and share it: it is safe for
// concurrent use. Flag reads never fail or block on the network; on any problem they return
// the fallback, and Detail tells you why.
type Client struct {
	opts Options
	http *http.Client

	mu      sync.RWMutex
	context EvalContext
	ruleset map[string]*Flag
	remote  map[string]EvalResult
	etag    string

	evMu   sync.Mutex
	queue  []event
	seen   map[string]struct{}
	served map[string]int

	lisMu     sync.Mutex
	listeners map[int]func([]string)
	nextLis   int

	ready    chan struct{}
	readyErr error
	stop     context.CancelFunc
	done     chan struct{}
	closed   sync.Once
	closing  chan struct{}
}

// New creates a client and starts fetching flags in the background. It returns an error
// only for invalid options; call Ready to wait for the first fetch.
//
// Polling and flushing run until Close is called or ctx is canceled.
func New(ctx context.Context, opts Options) (*Client, error) {
	if strings.TrimSpace(opts.SDKKey) == "" {
		return nil, errors.New("rolloutlab: Options.SDKKey is required")
	}
	if opts.BaseURL == "" {
		opts.BaseURL = DefaultBaseURL
	}
	opts.BaseURL = strings.TrimSuffix(opts.BaseURL, "/")
	if opts.Mode == "" {
		if strings.HasPrefix(opts.SDKKey, "rl_srv_") {
			opts.Mode = ModeLocal
		} else {
			opts.Mode = ModeRemote
		}
	}
	if opts.Mode != ModeLocal && opts.Mode != ModeRemote {
		return nil, fmt.Errorf("rolloutlab: unknown mode %q", opts.Mode)
	}
	if opts.PollInterval == 0 {
		opts.PollInterval = 30 * time.Second
	}
	if opts.FlushInterval == 0 {
		opts.FlushInterval = 5 * time.Second
	}
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 10 * time.Second}
	}
	if ctx == nil {
		ctx = context.Background()
	}
	bg, stop := context.WithCancel(ctx)
	c := &Client{
		opts:      opts,
		http:      hc,
		context:   opts.Context,
		ruleset:   map[string]*Flag{},
		remote:    map[string]EvalResult{},
		seen:      map[string]struct{}{},
		served:    map[string]int{},
		listeners: map[int]func([]string){},
		ready:     make(chan struct{}),
		stop:      stop,
		done:      make(chan struct{}),
		closing:   make(chan struct{}),
	}
	go c.run(bg)
	return c, nil
}

func (c *Client) run(ctx context.Context) {
	defer close(c.done)
	c.readyErr = c.Refresh(ctx)
	if c.readyErr != nil {
		c.report(c.readyErr)
	}
	close(c.ready)

	var poll, flush <-chan time.Time
	if c.opts.PollInterval > 0 {
		t := time.NewTicker(c.opts.PollInterval)
		defer t.Stop()
		poll = t.C
	}
	if c.opts.FlushInterval > 0 {
		t := time.NewTicker(c.opts.FlushInterval)
		defer t.Stop()
		flush = t.C
	}
	for {
		select {
		case <-ctx.Done():
			// The caller's context ended without Close: send what's queued on a fresh deadline.
			select {
			case <-c.closing:
			default:
				fctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				c.report(c.Flush(fctx))
				cancel()
			}
			return
		case <-poll:
			c.report(c.Refresh(ctx))
		case <-flush:
			c.report(c.Flush(ctx))
		}
	}
}

func (c *Client) report(err error) {
	if err != nil && c.opts.OnError != nil && !errors.Is(err, context.Canceled) {
		c.opts.OnError(err)
	}
}

// Ready waits for the first fetch to finish and returns its error, if any. Flags can be read
// before then and after a failed fetch: they serve Bootstrap values or the fallback.
func (c *Client) Ready(ctx context.Context) error {
	select {
	case <-c.ready:
		return c.readyErr
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) newRequest(ctx context.Context, method, path string, body any) (*http.Request, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.opts.BaseURL+path, r)
	if err != nil {
		return nil, err
	}
	req.Header.Set("x-rolloutlab-key", c.opts.SDKKey)
	req.Header.Set("content-type", "application/json")
	req.Header.Set("user-agent", "rolloutlab-go/"+Version)
	return req, nil
}

func (c *Client) do(req *http.Request) (*http.Response, error) {
	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("rolloutlab: %s %s: %w", req.Method, req.URL.Path, err)
	}
	return res, nil
}

// Refresh re-fetches flags now and notifies OnChange listeners of the keys whose values may
// have changed. Polling calls it for you.
func (c *Client) Refresh(ctx context.Context) error {
	if c.opts.Mode == ModeLocal {
		req, err := c.newRequest(ctx, http.MethodGet, "/sdk/v1/flags", nil)
		if err != nil {
			return err
		}
		c.mu.RLock()
		if c.etag != "" {
			req.Header.Set("if-none-match", c.etag)
		}
		c.mu.RUnlock()
		res, err := c.do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode == http.StatusNotModified {
			return nil
		}
		if res.StatusCode < 200 || res.StatusCode > 299 {
			return fmt.Errorf("rolloutlab: GET /sdk/v1/flags failed (%d)", res.StatusCode)
		}
		var body struct {
			Flags []*Flag `json:"flags"`
		}
		if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
			return fmt.Errorf("rolloutlab: GET /sdk/v1/flags: %w", err)
		}
		next := make(map[string]*Flag, len(body.Flags))
		var changed []string
		c.mu.Lock()
		for _, f := range body.Flags {
			if f == nil {
				continue
			}
			k := f.Key()
			if old, ok := c.ruleset[k]; !ok || old.Version() != f.Version() {
				changed = append(changed, k)
			}
			next[k] = f
		}
		c.ruleset = next
		c.etag = res.Header.Get("etag")
		c.mu.Unlock()
		c.emit(changed)
		return nil
	}

	c.mu.RLock()
	ec := c.context
	c.mu.RUnlock()
	if ec == nil {
		return nil
	}
	req, err := c.newRequest(ctx, http.MethodPost, "/sdk/v1/evaluate", map[string]any{"context": normalizeContext(ec)})
	if err != nil {
		return err
	}
	res, err := c.do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("rolloutlab: POST /sdk/v1/evaluate failed (%d)", res.StatusCode)
	}
	var body struct {
		Results map[string]EvalResult `json:"results"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return fmt.Errorf("rolloutlab: POST /sdk/v1/evaluate: %w", err)
	}
	var changed []string
	c.mu.Lock()
	for k, r := range body.Results {
		if old, ok := c.remote[k]; !ok || !jsonEqual(old.Value, r.Value) {
			changed = append(changed, k)
		}
	}
	c.remote = body.Results
	c.mu.Unlock()
	c.emit(changed)
	return nil
}

func jsonEqual(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return bytes.Equal(x, y)
}

// OnChange calls listener with the keys that changed after each fetch. It returns a function
// that removes the listener. Listeners run on the client's background goroutine.
func (c *Client) OnChange(listener func(keys []string)) (remove func()) {
	c.lisMu.Lock()
	defer c.lisMu.Unlock()
	id := c.nextLis
	c.nextLis++
	c.listeners[id] = listener
	return func() {
		c.lisMu.Lock()
		delete(c.listeners, id)
		c.lisMu.Unlock()
	}
}

func (c *Client) emit(keys []string) {
	if len(keys) == 0 {
		return
	}
	c.lisMu.Lock()
	ls := make([]func([]string), 0, len(c.listeners))
	for _, l := range c.listeners {
		ls = append(ls, l)
	}
	c.lisMu.Unlock()
	for _, l := range ls {
		l(append([]string(nil), keys...))
	}
}

// Context returns the default context set in Options or with Identify.
func (c *Client) Context() EvalContext {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.context
}

// Identify switches the default context, e.g. after sign-in. In remote mode it re-fetches.
func (c *Client) Identify(ctx context.Context, ec EvalContext) error {
	c.mu.Lock()
	c.context = ec
	c.mu.Unlock()
	if c.opts.Mode == ModeRemote {
		return c.Refresh(ctx)
	}
	return nil
}

func (c *Client) pick(ec []EvalContext) EvalContext {
	if len(ec) > 0 && ec[0] != nil {
		return ec[0]
	}
	return c.Context()
}

// Detail returns the full evaluation result with the variation and reason. Pass an
// EvalContext to evaluate for it instead of the default context.
func (c *Client) Detail(key string, fallback any, ec ...EvalContext) EvalResult {
	ctx := c.pick(ec)
	fb := toJSONValue(fallback)
	var r EvalResult
	if c.opts.Mode == ModeLocal {
		if ctx == nil {
			return EvalResult{FlagKey: key, Value: fallback, Reason: EvalReason{Kind: ReasonError, ErrorKind: ErrorMalformedFlag}}
		}
		c.mu.RLock()
		f := c.ruleset[key]
		c.mu.RUnlock()
		r = Evaluate(f, ctx, fb)
	} else {
		c.mu.RLock()
		res, ok := c.remote[key]
		c.mu.RUnlock()
		if ok {
			r = res
		} else {
			r = EvalResult{FlagKey: key, Value: fb, Reason: EvalReason{Kind: ReasonError, ErrorKind: ErrorFlagNotFound}}
		}
	}
	if r.Reason.Kind == ReasonError {
		if v, ok := c.opts.Bootstrap[key]; ok {
			r.Value = toJSONValue(v)
		}
	}
	if r.Reason.Kind != ReasonError && fb != nil && jsTypeof(fb) != jsTypeof(r.Value) {
		r.Value = fb
		r.Reason = EvalReason{Kind: ReasonError, ErrorKind: ErrorWrongType}
	}
	if ctx != nil && r.Variation != "" {
		c.recordExposure(key, r, jsString(toJSONValue(ctx["key"])))
	}
	r.FlagKey = key
	return r
}

// Variation returns a flag's value as a T, or fallback if the flag is missing, not loaded
// or can't be read as a T. Numbers convert to any Go number type, and JSON flags decode
// into structs, maps or slices.
//
//	limit := rolloutlab.Variation(client, "api.rate-limit", 100, user)
//	cfg := rolloutlab.Variation(client, "checkout.config", CheckoutConfig{}, user)
func Variation[T any](c *Client, key string, fallback T, ec ...EvalContext) T {
	v := c.Detail(key, fallback, ec...).Value
	return convert(v, fallback)
}

func convert[T any](v any, fallback T) T {
	if t, ok := v.(T); ok {
		return t
	}
	if v == nil {
		return fallback
	}
	// Numbers arrive as float64; JSON flags arrive as map[string]any or []any.
	target := reflect.TypeOf(&fallback).Elem()
	if f, ok := v.(float64); ok {
		rv := reflect.ValueOf(f)
		switch target.Kind() {
		case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
			reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64,
			reflect.Float32, reflect.Float64:
			return rv.Convert(target).Interface().(T)
		}
	}
	switch v.(type) {
	case map[string]any, []any:
		b, err := json.Marshal(v)
		if err != nil {
			return fallback
		}
		var out T
		if json.Unmarshal(b, &out) != nil {
			return fallback
		}
		return out
	}
	return fallback
}

// Bool returns a boolean flag's value.
func (c *Client) Bool(key string, fallback bool, ec ...EvalContext) bool {
	return Variation(c, key, fallback, ec...)
}

// IsEnabled is true only if the flag exists and serves true.
func (c *Client) IsEnabled(key string, ec ...EvalContext) bool {
	return c.Bool(key, false, ec...)
}

// String returns a string flag's value.
func (c *Client) String(key string, fallback string, ec ...EvalContext) string {
	return Variation(c, key, fallback, ec...)
}

// Number returns a number flag's value. Use Variation for other number types.
func (c *Client) Number(key string, fallback float64, ec ...EvalContext) float64 {
	return Variation(c, key, fallback, ec...)
}

// JSON returns a JSON flag's value: map[string]any or []any. Use Variation to decode it
// into a struct.
func (c *Client) JSON(key string, fallback any, ec ...EvalContext) any {
	return c.Detail(key, fallback, ec...).Value
}

// All returns every flag's value for ec (local mode) or for the default context (remote mode).
func (c *Client) All(ec ...EvalContext) map[string]any {
	out := map[string]any{}
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.opts.Mode == ModeRemote {
		for k, r := range c.remote {
			out[k] = r.Value
		}
		return out
	}
	ctx := c.context
	if len(ec) > 0 && ec[0] != nil {
		ctx = ec[0]
	}
	if ctx == nil {
		return out
	}
	for k, f := range c.ruleset {
		out[k] = Evaluate(f, ctx, nil).Value
	}
	return out
}

// Track records a conversion or metric event for experiments.
func (c *Client) Track(metric string, ec ...EvalContext) {
	c.track(metric, nil, ec)
}

// TrackValue records a conversion or metric event with a numeric value, such as revenue.
func (c *Client) TrackValue(metric string, value float64, ec ...EvalContext) {
	c.track(metric, &value, ec)
}

func (c *Client) track(metric string, value *float64, ec []EvalContext) {
	ctx := c.pick(ec)
	if ctx == nil {
		return
	}
	e := event{Type: "track", Metric: metric, Value: value, ContextKey: jsString(toJSONValue(ctx["key"])), TS: time.Now().UnixMilli()}
	c.evMu.Lock()
	c.queue = append(c.queue, e)
	c.evMu.Unlock()
}

func (c *Client) recordExposure(flagKey string, r EvalResult, contextKey string) {
	sk := flagKey + "\x00" + r.Variation
	id := sk + "\x00" + contextKey
	c.evMu.Lock()
	defer c.evMu.Unlock()
	c.served[sk]++
	if _, ok := c.seen[id]; ok {
		return
	}
	if len(c.seen) >= 50000 {
		c.seen = map[string]struct{}{}
	}
	c.seen[id] = struct{}{}
	typ := "evaluation"
	if c.opts.ExposeAll || r.Reason.InRollout {
		typ = "exposure"
	}
	c.queue = append(c.queue, event{Type: typ, FlagKey: flagKey, Variation: r.Variation, ContextKey: contextKey, TS: time.Now().UnixMilli()})
}

// Flush sends queued events now. Close calls it for you.
func (c *Client) Flush(ctx context.Context) error {
	c.evMu.Lock()
	if len(c.served) > 0 {
		ck := "sdk"
		if ec := c.Context(); ec != nil {
			ck = jsString(toJSONValue(ec["key"]))
		}
		now := time.Now().UnixMilli()
		for k, n := range c.served {
			i := strings.IndexByte(k, 0)
			v := float64(n)
			c.queue = append(c.queue, event{Type: "summary", FlagKey: k[:i], Variation: k[i+1:], Value: &v, ContextKey: ck, TS: now})
		}
		c.served = map[string]int{}
	}
	for len(c.queue) > 0 {
		n := min(len(c.queue), 1000)
		batch := append([]event(nil), c.queue[:n]...)
		c.queue = c.queue[n:]
		c.evMu.Unlock()
		err := c.send(ctx, batch)
		c.evMu.Lock()
		if err != nil {
			// put events back (bounded) and surface the error
			room := max(0, min(len(batch), 5000-len(c.queue)))
			c.queue = append(batch[:room:room], c.queue...)
			c.evMu.Unlock()
			return err
		}
	}
	c.evMu.Unlock()
	return nil
}

func (c *Client) send(ctx context.Context, batch []event) error {
	req, err := c.newRequest(ctx, http.MethodPost, "/sdk/v1/events", map[string]any{"events": batch})
	if err != nil {
		return err
	}
	res, err := c.do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, res.Body)
	res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("rolloutlab: POST /sdk/v1/events failed (%d)", res.StatusCode)
	}
	return nil
}

// Close stops polling and sends queued events, waiting up to 5 seconds. Call it on shutdown.
// It is safe to call more than once.
func (c *Client) Close() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return c.Shutdown(ctx)
}

// Shutdown is Close with your own deadline for sending queued events.
func (c *Client) Shutdown(ctx context.Context) error {
	var err error
	c.closed.Do(func() {
		close(c.closing)
		c.stop()
		<-c.done
		err = c.Flush(ctx)
	})
	return err
}
