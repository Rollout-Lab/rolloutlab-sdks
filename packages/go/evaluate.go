package rolloutlab

// Port of packages/core/src/evaluate.ts. Keep the two in step: the shared cases in
// packages/dart/test/fixtures/sdk_cases.json are generated from core and must keep passing.

import (
	"encoding/json"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// malformed is panicked by helpers when a flag doesn't have the shape evaluation needs.
// Evaluate recovers it and returns the fallback with a MALFORMED_FLAG reason.
type malformed struct{}

func get(m any, key string) any {
	if mm, ok := m.(map[string]any); ok {
		if v, ok := mm[key]; ok {
			return v
		}
	}
	return undefined
}

func list(v any) []any {
	if l, ok := v.([]any); ok {
		return l
	}
	panic(malformed{})
}

func attr(ctx map[string]any, path string) any {
	if v, ok := ctx[path]; ok {
		return v
	}
	// dotted paths: "account.plan"
	var cur any = ctx
	for _, part := range strings.Split(path, ".") {
		switch c := cur.(type) {
		case map[string]any:
			v, ok := c[part]
			if !ok {
				return undefined
			}
			cur = v
		case []any:
			if part == "length" {
				cur = float64(len(c))
			} else if isArrayIndex(part) {
				i, _ := strconv.Atoi(part)
				if i >= len(c) {
					return undefined
				}
				cur = c[i]
			} else {
				return undefined
			}
		default:
			return undefined
		}
	}
	return cur
}

var semverRe = regexp.MustCompile(`^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?`)

func parseSemver(v any) ([3]float64, bool) {
	s, ok := v.(string)
	if !ok {
		return [3]float64{}, false
	}
	m := semverRe.FindStringSubmatch(jsTrim(s))
	if m == nil {
		return [3]float64{}, false
	}
	var out [3]float64
	for i := 0; i < 3; i++ {
		if m[i+1] != "" {
			out[i], _ = strconv.ParseFloat(m[i+1], 64)
		}
	}
	return out, true
}

func cmpSemver(a, b [3]float64) float64 {
	for i := 0; i < 3; i++ {
		if a[i] != b[i] {
			return a[i] - b[i]
		}
	}
	return 0
}

var regexCache sync.Map // pattern -> *regexp.Regexp, or nil if it doesn't compile

// compileRegex compiles a "matches" pattern. Go's RE2 syntax covers the common JS patterns
// but not lookaround or backreferences; those never match, like an invalid JS regex.
func compileRegex(p string) *regexp.Regexp {
	if v, ok := regexCache.Load(p); ok {
		re, _ := v.(*regexp.Regexp)
		return re
	}
	re, err := regexp.Compile(p)
	if err != nil {
		re = nil
	}
	regexCache.Store(p, re)
	return re
}

func looseIn(actual, expected any) bool {
	return jsStrictEquals(actual, expected) || jsString(actual) == jsString(expected)
}

func matchOne(op, actual, expected any) bool {
	switch op {
	case "in":
		return looseIn(actual, expected)
	case "notIn":
		return !looseIn(actual, expected)
	case "contains", "startsWith", "endsWith", "matches":
		s, ok := actual.(string)
		if !ok {
			return false
		}
		e := jsString(expected)
		switch op {
		case "contains":
			return strings.Contains(s, e)
		case "startsWith":
			return strings.HasPrefix(s, e)
		case "endsWith":
			return strings.HasSuffix(s, e)
		default:
			re := compileRegex(e)
			return re != nil && re.MatchString(s)
		}
	case "lt":
		return jsNumber(actual) < jsNumber(expected)
	case "lte":
		return jsNumber(actual) <= jsNumber(expected)
	case "gt":
		return jsNumber(actual) > jsNumber(expected)
	case "gte":
		return jsNumber(actual) >= jsNumber(expected)
	case "semverEq", "semverLt", "semverGt":
		a, ok1 := parseSemver(actual)
		b, ok2 := parseSemver(expected)
		if !ok1 || !ok2 {
			return false
		}
		c := cmpSemver(a, b)
		switch op {
		case "semverEq":
			return c == 0
		case "semverLt":
			return c < 0
		default:
			return c > 0
		}
	case "exists":
		return !isNullish(actual)
	}
	return false
}

func clauseMatches(clause any, ctx map[string]any) bool {
	c, ok := clause.(map[string]any)
	if !ok {
		panic(malformed{})
	}
	op := c["op"]
	actual := attr(ctx, jsString(get(c, "attribute")))
	var result bool
	switch {
	case op == "exists":
		result = matchOne("exists", actual, nil)
	case isUndefined(actual):
		result = op == "notIn"
	default:
		values, isList := actual.([]any)
		if !isList {
			values = []any{actual}
		}
		expected := list(c["values"])
		if op == "notIn" {
			result = true
			for _, a := range values {
				for _, v := range expected {
					if !matchOne("notIn", a, v) {
						result = false
					}
				}
			}
		} else {
			// arrays in context match if any element matches any value
			for _, a := range values {
				for _, v := range expected {
					if matchOne(op, a, v) {
						result = true
					}
				}
			}
		}
	}
	if jsTruthy(get(c, "negate")) {
		return !result
	}
	return result
}

func resolveServe(serve any, flag map[string]any, ctx map[string]any) (variation any, inRollout bool) {
	s, ok := serve.(map[string]any)
	if !ok {
		panic(malformed{})
	}
	if v, ok := s["variation"]; ok {
		return v, false
	}
	rollout := list(s["rollout"])
	total := 0.0
	for _, w := range rollout {
		if _, ok := w.(map[string]any); !ok {
			panic(malformed{})
		}
		total += jsMax0(get(w, "weight"))
	}
	if !(total > 0) {
		return nil, false
	}
	by := s["bucketBy"]
	if by == nil {
		by = "key"
	}
	bv := attr(ctx, jsString(by))
	var bucketValue string
	if isNullish(bv) {
		bucketValue = jsString(attr(ctx, "key"))
	} else {
		bucketValue = jsString(bv)
	}
	seed := s["seed"]
	if seed == nil {
		seed = flag["salt"]
	}
	if seed == nil {
		seed = get(flag, "key")
	}
	b := Bucket(jsString(seed), bucketValue) * total
	acc := 0.0
	for _, w := range rollout {
		acc += jsMax0(get(w, "weight"))
		if b < acc {
			return get(w, "variation"), true
		}
	}
	return get(rollout[len(rollout)-1], "variation"), true
}

func flagVersion(flag map[string]any) int {
	v, _ := get(flag["config"], "version").(float64)
	return int(v)
}

func result(flag map[string]any, variationKey any, reason EvalReason, fallback any) EvalResult {
	key, _ := flag["key"].(string)
	for _, v := range list(flag["variations"]) {
		vk := get(v, "key")
		if jsStrictEquals(vk, variationKey) {
			value := get(v, "value")
			if isUndefined(value) {
				value = nil // a variation without a value serves undefined, which JSON makes null
			}
			name, ok := vk.(string)
			if !ok {
				name = jsString(vk)
			}
			return EvalResult{FlagKey: key, Value: value, Variation: name, Reason: reason, Version: flagVersion(flag)}
		}
	}
	return EvalResult{
		FlagKey: key, Value: fallback,
		Reason:  EvalReason{Kind: ReasonError, ErrorKind: ErrorMalformedFlag},
		Version: flagVersion(flag),
	}
}

func ruleID(id any) string {
	if isNullish(id) {
		return ""
	}
	return jsString(id)
}

// Evaluate evaluates one flag for one context. It is pure, safe for concurrent use and
// never panics: a nil flag returns fallback with FLAG_NOT_FOUND, and a flag that can't be
// evaluated returns fallback with MALFORMED_FLAG.
func Evaluate(flag *Flag, ctx EvalContext, fallback any) (res EvalResult) {
	if flag == nil || flag.raw == nil {
		return EvalResult{Value: fallback, Reason: EvalReason{Kind: ReasonError, ErrorKind: ErrorFlagNotFound}}
	}
	f := flag.raw
	defer func() {
		// malformed{} from a bad flag; anything else would be a bug, which still must not
		// take the caller's request down
		if r := recover(); r != nil {
			res = EvalResult{FlagKey: flag.Key(), Value: fallback, Reason: EvalReason{Kind: ReasonError, ErrorKind: ErrorMalformedFlag}}
		}
	}()
	c := normalizeContext(ctx)

	cfg, ok := f["config"].(map[string]any)
	if !ok {
		panic(malformed{})
	}
	if !jsTruthy(get(cfg, "enabled")) {
		return result(f, get(cfg, "offVariation"), EvalReason{Kind: ReasonOff}, fallback)
	}

	if t, ok := cfg["targets"]; ok && t != nil {
		targets, ok := t.(map[string]any)
		if !ok {
			panic(malformed{})
		}
		order := flag.targetOrder
		if len(order) != len(targets) {
			order = order[:0:0]
			for k := range targets {
				order = append(order, k)
			}
			sort.Strings(order) // built in code, not decoded: insertion order is unknown
		}
		key := attr(c, "key")
		for _, variation := range jsObjectOrder(order) {
			for _, k := range list(targets[variation]) {
				if jsStrictEquals(k, key) {
					return result(f, variation, EvalReason{Kind: ReasonTargetMatch}, fallback)
				}
			}
		}
	}

	if r, ok := cfg["rules"]; ok && r != nil {
		for _, rule := range list(r) {
			rm, ok := rule.(map[string]any)
			if !ok {
				panic(malformed{})
			}
			all := true
			for _, cl := range list(rm["clauses"]) {
				if !clauseMatches(cl, c) {
					all = false
					break
				}
			}
			if all {
				v, inRollout := resolveServe(rm["serve"], f, c)
				return result(f, v, EvalReason{Kind: ReasonRuleMatch, RuleID: ruleID(get(rm, "id")), InRollout: inRollout}, fallback)
			}
		}
	}

	v, inRollout := resolveServe(cfg["fallthrough"], f, c)
	return result(f, v, EvalReason{Kind: ReasonFallthrough, InRollout: inRollout}, fallback)
}

// normalizeContext converts a context built from Go values (ints, []string, structs…) into
// the JSON values evaluation works on. Already-JSON values are reused as they are.
func normalizeContext(ctx EvalContext) map[string]any {
	if ctx == nil {
		return map[string]any{}
	}
	out := make(map[string]any, len(ctx))
	for k, v := range ctx {
		out[k] = toJSONValue(v)
	}
	return out
}

func toJSONValue(v any) any {
	switch x := v.(type) {
	case nil, string, bool, float64:
		return x
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case int32:
		return float64(x)
	case uint:
		return float64(x)
	case uint64:
		return float64(x)
	case uint32:
		return float64(x)
	case float32:
		return float64(x)
	case json.Number:
		f, _ := x.Float64()
		return f
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = toJSONValue(e)
		}
		return out
	case []string:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = e
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[k] = toJSONValue(e)
		}
		return out
	case EvalContext:
		return normalizeContext(x)
	case map[string]string:
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[k] = e
		}
		return out
	}
	// Anything else (structs, other slices and maps, named types): let encoding/json decide.
	rv := reflect.ValueOf(v)
	if (rv.Kind() == reflect.Pointer || rv.Kind() == reflect.Map || rv.Kind() == reflect.Slice) && rv.IsNil() {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return undefined
	}
	var out any
	if json.Unmarshal(b, &out) != nil {
		return undefined
	}
	return out
}
