package rolloutlab

import (
	"encoding/json"
)

// EvalContext is the thing being evaluated: a user, device, account or request.
//
// "key" is required and is what percentage rollouts bucket on by default. Any other
// attribute ("plan", "country", "appVersion", nested maps for dotted paths such as
// "account.plan") can be used in targeting rules. Values must be JSON-compatible: strings,
// numbers, booleans, nil, slices, maps, or structs that encoding/json can marshal.
//
//	user := rolloutlab.EvalContext{"key": u.ID, "plan": "pro", "account": map[string]any{"id": "acct-221"}}
type EvalContext map[string]any

// Reason kinds: why a flag returned the value it did.
const (
	ReasonOff         = "OFF"
	ReasonTargetMatch = "TARGET_MATCH"
	ReasonRuleMatch   = "RULE_MATCH"
	ReasonFallthrough = "FALLTHROUGH"
	ReasonError       = "ERROR"
)

// Error kinds, set on EvalReason.ErrorKind when Kind is ReasonError.
const (
	ErrorFlagNotFound  = "FLAG_NOT_FOUND"
	ErrorMalformedFlag = "MALFORMED_FLAG"
	ErrorWrongType     = "WRONG_TYPE"
)

// EvalReason explains an EvalResult.
type EvalReason struct {
	// Kind is one of ReasonOff, ReasonTargetMatch, ReasonRuleMatch, ReasonFallthrough or ReasonError.
	Kind string `json:"kind"`
	// RuleID is the matching rule's id, for ReasonRuleMatch.
	RuleID string `json:"ruleId,omitempty"`
	// InRollout is true when the value came from a percentage rollout (eligible for experiments).
	InRollout bool `json:"inRollout,omitempty"`
	// ErrorKind is one of ErrorFlagNotFound, ErrorMalformedFlag or ErrorWrongType.
	ErrorKind string `json:"errorKind,omitempty"`
}

// MarshalJSON writes the reason in the shape every SDK and the API use: inRollout is
// present (true or false) for rule matches and fallthroughs only.
func (r EvalReason) MarshalJSON() ([]byte, error) {
	out := map[string]any{"kind": r.Kind}
	if r.RuleID != "" {
		out["ruleId"] = r.RuleID
	}
	if r.Kind == ReasonRuleMatch || r.Kind == ReasonFallthrough {
		out["inRollout"] = r.InRollout
	}
	if r.ErrorKind != "" {
		out["errorKind"] = r.ErrorKind
	}
	return json.Marshal(out)
}

// String formats the reason the way the example apps print it: "RULE_MATCH paid-plans rollout".
func (r EvalReason) String() string {
	s := r.Kind
	if r.RuleID != "" {
		s += " " + r.RuleID
	}
	if r.InRollout {
		s += " rollout"
	}
	if r.ErrorKind != "" {
		s += " " + r.ErrorKind
	}
	return s
}

// EvalResult is a flag's value for one context, with the variation and the reason.
type EvalResult struct {
	FlagKey string `json:"flagKey"`
	// Value is the served value: bool, string, float64, nil, map[string]any or []any.
	Value any `json:"value"`
	// Variation is the served variation's key, or "" when the fallback was returned.
	Variation string     `json:"variation"`
	Reason    EvalReason `json:"reason"`
	// Version is the flag config version this result came from, or 0 when unknown.
	Version int `json:"version,omitempty"`
}

// MarshalJSON writes variation as null when the fallback was returned, like the other SDKs.
func (r EvalResult) MarshalJSON() ([]byte, error) {
	out := map[string]any{"flagKey": r.FlagKey, "value": r.Value, "variation": nil, "reason": r.Reason}
	if r.Variation != "" {
		out["variation"] = r.Variation
	}
	if r.Version != 0 {
		out["version"] = r.Version
	}
	return json.Marshal(out)
}

// UnmarshalJSON reads a result from the /sdk/v1/evaluate API, where variation may be null.
func (r *EvalResult) UnmarshalJSON(b []byte) error {
	var raw struct {
		FlagKey   string      `json:"flagKey"`
		Value     any         `json:"value"`
		Variation *string     `json:"variation"`
		Reason    *EvalReason `json:"reason"`
		Version   float64     `json:"version"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	*r = EvalResult{FlagKey: raw.FlagKey, Value: raw.Value, Version: int(raw.Version)}
	if raw.Variation != nil {
		r.Variation = *raw.Variation
	}
	if raw.Reason != nil {
		r.Reason = *raw.Reason
	} else {
		r.Reason = EvalReason{Kind: ReasonError, ErrorKind: ErrorMalformedFlag}
	}
	return nil
}
