package rolloutlab

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
)

// Flag is one flag with its config for one environment, as served by GET /sdk/v1/flags.
//
// It is kept as decoded JSON rather than a typed struct so that a malformed config is
// evaluated exactly as @rolloutlab/core evaluates it (fallback with a MALFORMED_FLAG reason)
// instead of failing to parse. Create one with ParseFlag or json.Unmarshal.
type Flag struct {
	raw map[string]any
	// targetOrder is the key order of config.targets in the JSON. Targets are checked in
	// JS object order, which Go maps don't keep.
	targetOrder []string
}

// ParseFlag decodes one flag snapshot.
func ParseFlag(data []byte) (*Flag, error) {
	f := &Flag{}
	if err := json.Unmarshal(data, f); err != nil {
		return nil, err
	}
	return f, nil
}

// Key is the flag key, or "" if the snapshot has none.
func (f *Flag) Key() string {
	if f == nil {
		return ""
	}
	s, _ := f.raw["key"].(string)
	return s
}

// Version is config.version, or 0 when absent.
func (f *Flag) Version() int {
	if f == nil {
		return 0
	}
	cfg, _ := f.raw["config"].(map[string]any)
	v, _ := cfg["version"].(float64)
	return int(v)
}

// UnmarshalJSON implements json.Unmarshaler.
func (f *Flag) UnmarshalJSON(b []byte) error {
	var raw map[string]any
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	if raw == nil {
		return fmt.Errorf("rolloutlab: flag must be a JSON object")
	}
	var shape struct {
		Config struct {
			Targets json.RawMessage `json:"targets"`
		} `json:"config"`
	}
	_ = json.Unmarshal(b, &shape) // a config of the wrong type is handled at evaluation time
	f.raw = raw
	f.targetOrder = objectKeys(shape.Config.Targets)
	return nil
}

// MarshalJSON implements json.Marshaler. Target order is not preserved.
func (f *Flag) MarshalJSON() ([]byte, error) { return json.Marshal(f.raw) }

// objectKeys returns the keys of a JSON object in document order (first occurrence wins,
// as in JSON.parse), or nil if raw is not an object.
func objectKeys(raw json.RawMessage) []string {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return nil
	}
	var keys []string
	seen := map[string]bool{}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return keys
		}
		k, _ := t.(string)
		if !seen[k] {
			seen[k] = true
			keys = append(keys, k)
		}
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return keys
		}
	}
	return keys
}

// jsObjectOrder sorts keys the way JS Object.entries visits them: integer-like keys
// ascending first, then the rest in insertion order.
func jsObjectOrder(keys []string) []string {
	var ints, rest []string
	for _, k := range keys {
		if isArrayIndex(k) {
			ints = append(ints, k)
		} else {
			rest = append(rest, k)
		}
	}
	sort.SliceStable(ints, func(i, j int) bool {
		a, _ := strconv.ParseUint(ints[i], 10, 64)
		b, _ := strconv.ParseUint(ints[j], 10, 64)
		return a < b
	})
	return append(ints, rest...)
}

func isArrayIndex(k string) bool {
	n, err := strconv.ParseUint(k, 10, 64)
	return err == nil && n < 4294967295 && strconv.FormatUint(n, 10) == k
}
