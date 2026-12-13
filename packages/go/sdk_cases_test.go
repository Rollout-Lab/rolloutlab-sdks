package rolloutlab

// Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts).
// The fixture lives with the Dart SDK; every SDK reads the same file.

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

const casesFile = "../dart/test/fixtures/sdk_cases.json"

type sdkCases struct {
	Version int `json:"version"`
	Hash    []struct {
		Input  string `json:"input"`
		Hash32 uint32 `json:"hash32"`
	} `json:"hash"`
	Bucket []struct {
		Seed   string  `json:"seed"`
		Value  string  `json:"value"`
		Bucket float64 `json:"bucket"`
	} `json:"bucket"`
	Evaluations []struct {
		Name     string          `json:"name"`
		Flag     json.RawMessage `json:"flag"`
		Context  EvalContext     `json:"context"`
		Fallback any             `json:"fallback"`
		Expected any             `json:"expected"`
	} `json:"evaluations"`
}

func loadCases(t *testing.T) sdkCases {
	t.Helper()
	b, err := os.ReadFile(casesFile)
	if err != nil {
		t.Fatalf("read shared SDK cases: %v", err)
	}
	var c sdkCases
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	return c
}

func TestSuiteVersion(t *testing.T) {
	if v := loadCases(t).Version; v != 1 {
		t.Fatalf("suite version %d, want 1", v)
	}
}

func TestHash32Cases(t *testing.T) {
	for _, c := range loadCases(t).Hash {
		if got := Hash32(c.Input); got != c.Hash32 {
			t.Errorf("Hash32(%q) = %d, want %d", c.Input, got, c.Hash32)
		}
	}
}

func TestBucketCases(t *testing.T) {
	for _, c := range loadCases(t).Bucket {
		if got := Bucket(c.Seed, c.Value); got != c.Bucket {
			t.Errorf("Bucket(%q, %q) = %v, want %v", c.Seed, c.Value, got, c.Bucket)
		}
	}
}

func TestEvaluateCases(t *testing.T) {
	for _, c := range loadCases(t).Evaluations {
		t.Run(c.Name, func(t *testing.T) {
			var flag *Flag
			if string(c.Flag) != "null" && len(c.Flag) > 0 {
				var err error
				if flag, err = ParseFlag(c.Flag); err != nil {
					t.Fatal(err)
				}
			}
			r := Evaluate(flag, c.Context, c.Fallback)
			var variation any
			if r.Variation != "" {
				variation = r.Variation
			}
			b, _ := json.Marshal(map[string]any{"value": r.Value, "variation": variation, "reason": r.Reason})
			var got any
			_ = json.Unmarshal(b, &got)
			if !reflect.DeepEqual(got, c.Expected) {
				want, _ := json.Marshal(c.Expected)
				t.Errorf("got  %s\nwant %s", b, want)
			}
		})
	}
}
