package rolloutlab

import "context"

type ctxKey struct{}

// NewContext returns a copy of parent that carries ec. Use it in HTTP middleware to
// resolve the user once per request, then read it in handlers with FromContext.
func NewContext(parent context.Context, ec EvalContext) context.Context {
	return context.WithValue(parent, ctxKey{}, ec)
}

// FromContext returns the EvalContext stored by NewContext, or nil.
func FromContext(ctx context.Context) EvalContext {
	ec, _ := ctx.Value(ctxKey{}).(EvalContext)
	return ec
}
