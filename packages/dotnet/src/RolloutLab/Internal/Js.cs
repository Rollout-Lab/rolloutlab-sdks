// JavaScript value semantics that evaluation depends on.
//
// Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Operators there use JS
// coercions such as String(x) and Number(x), so this file reproduces them for the JSON values a context
// or flag can hold. Every SDK must give the same answer as core.
//
// Values are JsonElement? : null means "missing" (JS undefined), JsonValueKind.Null is an explicit null.
using System;
using System.Globalization;
using System.Numerics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RolloutLab.Internal
{
    internal static class Js
    {
        public static bool IsNullish(JsonElement? v) => v is null || v.Value.ValueKind == JsonValueKind.Null;

        /// <summary>JS <c>String(value)</c>.</summary>
        public static string ToJsString(JsonElement? value)
        {
            if (value is null) return "undefined";
            var v = value.Value;
            switch (v.ValueKind)
            {
                case JsonValueKind.Null: return "null";
                case JsonValueKind.String: return v.GetString()!;
                case JsonValueKind.True: return "true";
                case JsonValueKind.False: return "false";
                case JsonValueKind.Number: return NumberToString(GetNumber(v));
                case JsonValueKind.Array:
                    var sb = new StringBuilder();
                    var first = true;
                    foreach (var e in v.EnumerateArray())
                    {
                        if (!first) sb.Append(',');
                        first = false;
                        if (e.ValueKind != JsonValueKind.Null) sb.Append(ToJsString(e));
                    }
                    return sb.ToString();
                default: return "[object Object]";
            }
        }

        /// <summary>A JSON number as a JS number (a double; out-of-range values become ±Infinity).</summary>
        public static double GetNumber(JsonElement v)
        {
            if (v.TryGetDouble(out var d)) return d;
            return ParseDouble(v.GetRawText());
        }

        private static double ParseDouble(string s)
        {
            if (double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) return d;
            // .NET Framework throws on overflow where JS gives Infinity.
            return s.TrimStart().StartsWith("-", StringComparison.Ordinal) ? double.NegativeInfinity : double.PositiveInfinity;
        }

        /// <summary>JS <c>Number.prototype.toString()</c>: shortest round-trip digits, with JS's switch to
        /// exponent notation at 1e21 and 1e-7.</summary>
        public static string NumberToString(double d)
        {
            if (double.IsNaN(d)) return "NaN";
            if (double.IsPositiveInfinity(d)) return "Infinity";
            if (double.IsNegativeInfinity(d)) return "-Infinity";
            if (d == 0) return "0";
            var negative = d < 0;
            // "R" gives the shortest digits that round-trip on .NET Core 3.0+, like JS; only the layout differs.
            var s = Math.Abs(d).ToString("R", CultureInfo.InvariantCulture);
            var exp = 0;
            var e = s.IndexOfAny(new[] { 'E', 'e' });
            if (e >= 0)
            {
                exp = int.Parse(s.Substring(e + 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
                s = s.Substring(0, e);
            }
            var dot = s.IndexOf('.');
            var intPart = dot >= 0 ? s.Substring(0, dot) : s;
            var frac = dot >= 0 ? s.Substring(dot + 1) : "";
            var digits = intPart + frac;
            var n = intPart.Length + exp; // position of the decimal point within digits
            var lead = 0;
            while (lead < digits.Length && digits[lead] == '0') lead++;
            digits = digits.Substring(lead);
            n -= lead;
            digits = digits.TrimEnd('0');
            if (digits.Length == 0) return "0";
            var k = digits.Length;
            string output;
            if (k <= n && n <= 21) output = digits + new string('0', n - k);
            else if (0 < n && n <= 21) output = digits.Substring(0, n) + "." + digits.Substring(n);
            else if (-6 < n && n <= 0) output = "0." + new string('0', -n) + digits;
            else
            {
                var e1 = n - 1;
                var sign = e1 < 0 ? "-" : "+";
                output = k == 1
                    ? digits + "e" + sign + Math.Abs(e1).ToString(CultureInfo.InvariantCulture)
                    : digits[0] + "." + digits.Substring(1) + "e" + sign + Math.Abs(e1).ToString(CultureInfo.InvariantCulture);
            }
            return negative ? "-" + output : output;
        }

        private static readonly Regex Decimal = new Regex(@"^[+-]?(?:Infinity|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$", RegexOptions.CultureInvariant);
        private static readonly Regex Radix = new Regex(@"^0([xXoObB])([0-9a-fA-F]+)$", RegexOptions.CultureInvariant);

        /// <summary>JS <c>Number(value)</c>.</summary>
        public static double ToNumber(JsonElement? value)
        {
            if (value is null) return double.NaN;
            var v = value.Value;
            switch (v.ValueKind)
            {
                case JsonValueKind.Null: return 0;
                case JsonValueKind.True: return 1;
                case JsonValueKind.False: return 0;
                case JsonValueKind.Number: return GetNumber(v);
                case JsonValueKind.String: return StringToNumber(v.GetString()!);
                case JsonValueKind.Array: return StringToNumber(ToJsString(v));
                default: return double.NaN;
            }
        }

        private static double StringToNumber(string str)
        {
            var s = Trim(str);
            if (s.Length == 0) return 0;
            if (Decimal.IsMatch(s))
            {
                if (s.EndsWith("Infinity", StringComparison.Ordinal))
                    return s.StartsWith("-", StringComparison.Ordinal) ? double.NegativeInfinity : double.PositiveInfinity;
                return ParseDouble(s);
            }
            var m = Radix.Match(s);
            if (m.Success)
            {
                var radix = char.ToLowerInvariant(m.Groups[1].Value[0]) switch { 'x' => 16, 'o' => 8, _ => 2 };
                var n = BigInteger.Zero;
                foreach (var c in m.Groups[2].Value)
                {
                    var digit = c <= '9' ? c - '0' : char.ToLowerInvariant(c) - 'a' + 10;
                    if (digit >= radix) return double.NaN;
                    n = n * radix + digit;
                }
                return (double)n;
            }
            return double.NaN;
        }

        /// <summary>JS <c>String.prototype.trim()</c>: strips ECMAScript white space and line terminators.</summary>
        public static string Trim(string s)
        {
            int start = 0, end = s.Length;
            while (start < end && IsJsSpace(s[start])) start++;
            while (end > start && IsJsSpace(s[end - 1])) end--;
            return s.Substring(start, end - start);
        }

        private static bool IsJsSpace(char c) =>
            c == '\t' || c == '\n' || c == '\v' || c == '\f' || c == '\r' || c == ' ' || c == '\u00a0' ||
            c == '\u2028' || c == '\u2029' || c == '\ufeff' ||
            (c != '\u0085' && CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.SpaceSeparator);

        /// <summary>JS truthiness.</summary>
        public static bool Truthy(JsonElement? value)
        {
            if (value is null) return false;
            var v = value.Value;
            switch (v.ValueKind)
            {
                case JsonValueKind.Null:
                case JsonValueKind.False: return false;
                case JsonValueKind.True: return true;
                case JsonValueKind.Number:
                    var d = GetNumber(v);
                    return d != 0 && !double.IsNaN(d);
                case JsonValueKind.String: return v.GetString()!.Length > 0;
                default: return true;
            }
        }

        /// <summary>JS <c>===</c> for JSON values. Two objects or arrays are never the same object here.</summary>
        public static bool StrictEquals(JsonElement? a, JsonElement? b)
        {
            if (a is null || b is null) return a is null && b is null;
            var x = a.Value;
            var y = b.Value;
            switch (x.ValueKind)
            {
                case JsonValueKind.Null: return y.ValueKind == JsonValueKind.Null;
                case JsonValueKind.True:
                case JsonValueKind.False: return x.ValueKind == y.ValueKind;
                case JsonValueKind.String: return y.ValueKind == JsonValueKind.String && string.Equals(x.GetString(), y.GetString(), StringComparison.Ordinal);
                case JsonValueKind.Number: return y.ValueKind == JsonValueKind.Number && GetNumber(x) == GetNumber(y);
                default: return false;
            }
        }

        /// <summary>JS <c>typeof</c> for JSON values.</summary>
        public static string TypeOf(JsonElement? value)
        {
            if (value is null) return "undefined";
            return value.Value.ValueKind switch
            {
                JsonValueKind.True or JsonValueKind.False => "boolean",
                JsonValueKind.Number => "number",
                JsonValueKind.String => "string",
                _ => "object",
            };
        }

        /// <summary>JS <c>Math.max(0, Number(x))</c>, where NaN stays NaN.</summary>
        public static double Max0(JsonElement? x)
        {
            var n = ToNumber(x);
            if (double.IsNaN(n)) return n;
            return n > 0 ? n : 0;
        }
    }
}
