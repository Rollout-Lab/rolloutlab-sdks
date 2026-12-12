package rolloutlab

// JavaScript value semantics that evaluation depends on.
//
// Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Its operators
// use JS coercions such as String(x) and Number(x), so this file reproduces them for the JSON
// values a context or flag can hold: nil, bool, float64, string, []any and map[string]any.
// Every SDK must give the same answer as core.

import (
	"math"
	"math/big"
	"regexp"
	"strconv"
	"strings"
)

// undefinedT marks an attribute that is absent, which JS sees as undefined (unlike null).
type undefinedT struct{}

var undefined any = undefinedT{}

func isUndefined(v any) bool { _, ok := v.(undefinedT); return ok }

func isNullish(v any) bool { return v == nil || isUndefined(v) }

// jsString is JS String(value).
func jsString(v any) string {
	switch x := v.(type) {
	case undefinedT:
		return "undefined"
	case nil:
		return "null"
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		return jsNumberToString(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			if !isNullish(e) {
				parts[i] = jsString(e)
			}
		}
		return strings.Join(parts, ",")
	default:
		return "[object Object]"
	}
}

// jsNumberToString is JS Number.prototype.toString(): shortest round-trip digits, with the
// fixed/exponential switch at 1e21 and 1e-7 that JS uses.
func jsNumberToString(d float64) string {
	switch {
	case math.IsNaN(d):
		return "NaN"
	case math.IsInf(d, 1):
		return "Infinity"
	case math.IsInf(d, -1):
		return "-Infinity"
	case d == 0:
		return "0"
	}
	sign := ""
	if d < 0 {
		sign = "-"
		d = -d
	}
	// "d.ddddde±x": Go also picks the shortest digits that round-trip; only the layout differs.
	s := strconv.FormatFloat(d, 'e', -1, 64)
	e := strings.IndexByte(s, 'e')
	exp, _ := strconv.Atoi(s[e+1:])
	digits := strings.Replace(s[:e], ".", "", 1)
	k := len(digits)
	n := exp + 1 // position of the decimal point relative to the start of digits
	var out string
	switch {
	case k <= n && n <= 21:
		out = digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		out = digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		out = "0." + strings.Repeat("0", -n) + digits
	default:
		es := "+"
		if n-1 < 0 {
			es = "-"
		}
		ev := strconv.Itoa(abs(n - 1))
		if k == 1 {
			out = digits + "e" + es + ev
		} else {
			out = digits[:1] + "." + digits[1:] + "e" + es + ev
		}
	}
	return sign + out
}

func abs(i int) int {
	if i < 0 {
		return -i
	}
	return i
}

var (
	jsDecimal = regexp.MustCompile(`^[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$`)
	jsRadix   = regexp.MustCompile(`^0([xXoObB])([0-9a-fA-F]+)$`)
)

// jsWhitespace matches what String.prototype.trim removes.
func jsWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

func jsTrim(s string) string { return strings.TrimFunc(s, jsWhitespace) }

// jsNumber is JS Number(value).
func jsNumber(v any) float64 {
	switch x := v.(type) {
	case undefinedT:
		return math.NaN()
	case nil:
		return 0
	case bool:
		if x {
			return 1
		}
		return 0
	case float64:
		return x
	case string:
		s := jsTrim(x)
		if s == "" {
			return 0
		}
		if jsDecimal.MatchString(s) {
			if strings.HasSuffix(s, "Infinity") {
				if s[0] == '-' {
					return math.Inf(-1)
				}
				return math.Inf(1)
			}
			f, _ := strconv.ParseFloat(s, 64) // out-of-range values come back as ±Inf or 0, like JS
			return f
		}
		if m := jsRadix.FindStringSubmatch(s); m != nil {
			base := map[byte]int{'x': 16, 'o': 8, 'b': 2}[strings.ToLower(m[1])[0]]
			n, ok := new(big.Int).SetString(m[2], base)
			if !ok {
				return math.NaN()
			}
			f, _ := new(big.Float).SetInt(n).Float64()
			return f
		}
		return math.NaN()
	case []any:
		return jsNumber(jsString(x))
	default:
		return math.NaN()
	}
}

// jsTypeof is JS typeof for JSON values (null is "object").
func jsTypeof(v any) string {
	switch v.(type) {
	case undefinedT:
		return "undefined"
	case bool:
		return "boolean"
	case float64:
		return "number"
	case string:
		return "string"
	default:
		return "object"
	}
}

// jsTruthy is JS truthiness for JSON values.
func jsTruthy(v any) bool {
	switch x := v.(type) {
	case undefinedT, nil:
		return false
	case bool:
		return x
	case float64:
		return x != 0 && !math.IsNaN(x)
	case string:
		return x != ""
	default:
		return true
	}
}

// jsStrictEquals is JS === for JSON values. Objects and arrays compare by identity, and
// decoded JSON never shares them, so two of them are never equal.
func jsStrictEquals(a, b any) bool {
	switch x := a.(type) {
	case undefinedT:
		return isUndefined(b)
	case nil:
		return b == nil
	case float64:
		y, ok := b.(float64)
		return ok && x == y
	case string:
		y, ok := b.(string)
		return ok && x == y
	case bool:
		y, ok := b.(bool)
		return ok && x == y
	}
	return false
}

// jsMax0 is JS Math.max(0, x) with Number coercion (NaN stays NaN).
func jsMax0(v any) float64 {
	n := jsNumber(v)
	if math.IsNaN(n) || n > 0 {
		return n
	}
	return 0
}
