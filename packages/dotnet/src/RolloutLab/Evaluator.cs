// Port of packages/core/src/evaluate.ts. Keep the two in step: the shared cases generated from core
// (packages/dart/test/fixtures/sdk_cases.json) must keep passing.
//
// Flags are evaluated as JSON (the /sdk/v1/flags payload) rather than typed models, so malformed configs
// behave exactly as they do in core instead of failing to parse.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using RolloutLab.Internal;

namespace RolloutLab
{
    /// <summary>The result of evaluating one flag, with the value as JSON.</summary>
    public sealed class EvalResult
    {
        internal EvalResult(string flagKey, JsonElement? value, string? variation, EvalReason reason, int? version)
        {
            FlagKey = flagKey;
            Value = value;
            Variation = variation;
            Reason = reason;
            Version = version;
        }

        /// <summary>The flag's key.</summary>
        public string FlagKey { get; }

        /// <summary>The served value as JSON, or the fallback (null when there is none) on an error.</summary>
        public JsonElement? Value { get; }

        /// <summary>The served variation's key, or null when the fallback was returned.</summary>
        public string? Variation { get; }

        /// <summary>Why the flag returned this value.</summary>
        public EvalReason Reason { get; }

        /// <summary>The flag config version, when known.</summary>
        public int? Version { get; }

        internal EvalResult With(JsonElement? value = null, EvalReason? reason = null, string? flagKey = null, bool keepValue = false) =>
            new EvalResult(flagKey ?? FlagKey, keepValue ? Value : value, Variation, reason ?? Reason, Version);
    }

    /// <summary>
    /// Pure flag evaluation, the same as <c>evaluate()</c> in <c>@rolloutlab/core</c>. The client uses it for local
    /// evaluation; you only need it directly to evaluate a ruleset you hold yourself.
    /// </summary>
    public static class Evaluator
    {
        internal static readonly JsonElement JsonNull = Parse("null");

        internal static JsonElement Parse(string json)
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.Clone();
        }

        private sealed class MalformedException : Exception
        {
        }

        private static JsonElement? Get(JsonElement? obj, string key) =>
            obj is { ValueKind: JsonValueKind.Object } o && o.TryGetProperty(key, out var v) ? v : (JsonElement?)null;

        private static JsonElement? Attr(JsonElement ctx, string path)
        {
            if (ctx.ValueKind == JsonValueKind.Object && ctx.TryGetProperty(path, out var direct)) return direct;
            // dotted paths: "account.plan"
            JsonElement cur = ctx;
            foreach (var part in path.Split('.'))
            {
                if (cur.ValueKind == JsonValueKind.Object && cur.TryGetProperty(part, out var next))
                {
                    cur = next;
                }
                else if (cur.ValueKind == JsonValueKind.Array)
                {
                    var len = cur.GetArrayLength();
                    if (part == "length")
                    {
                        cur = Parse(len.ToString(CultureInfo.InvariantCulture));
                    }
                    else if (int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out var i) &&
                             i.ToString(CultureInfo.InvariantCulture) == part && i < len)
                    {
                        cur = cur[i];
                    }
                    else return null;
                }
                else return null;
            }
            return cur;
        }

        private static readonly Regex Semver = new Regex(@"^v?([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+))?", RegexOptions.CultureInvariant);

        private static double[]? ParseSemver(JsonElement? v)
        {
            if (v is not { ValueKind: JsonValueKind.String } s) return null;
            var m = Semver.Match(Js.Trim(s.GetString()!));
            if (!m.Success) return null;
            double Num(Group g) => g.Success ? double.Parse(g.Value, NumberStyles.None, CultureInfo.InvariantCulture) : 0;
            return new[] { Num(m.Groups[1]), Num(m.Groups[2]), Num(m.Groups[3]) };
        }

        private static double CmpSemver(double[] a, double[] b)
        {
            for (var i = 0; i < 3; i++) if (a[i] != b[i]) return a[i] - b[i];
            return 0;
        }

        private static bool LooseIn(JsonElement? actual, JsonElement? expected) =>
            Js.StrictEquals(actual, expected) || Js.ToJsString(actual) == Js.ToJsString(expected);

        private static readonly ConcurrentDictionary<string, Regex?> Regexes = new ConcurrentDictionary<string, Regex?>(StringComparer.Ordinal);

        // JS regexes, as close as .NET allows: ECMAScript mode (ASCII \d \w \s) when the pattern supports it, and a
        // timeout so a pathological pattern can't stall a request.
        private static Regex? JsRegex(string pattern)
        {
            if (Regexes.Count > 1000) Regexes.Clear();
            return Regexes.GetOrAdd(pattern, p =>
            {
                var timeout = TimeSpan.FromMilliseconds(100);
                try
                {
                    return new Regex(p, RegexOptions.ECMAScript, timeout);
                }
                catch (ArgumentException)
                {
                    try
                    {
                        return new Regex(p, RegexOptions.CultureInvariant, timeout);
                    }
                    catch (ArgumentException)
                    {
                        return null;
                    }
                }
            });
        }

        private static bool MatchOne(string? op, JsonElement? actual, JsonElement? expected)
        {
            string? Str() => actual is { ValueKind: JsonValueKind.String } a ? a.GetString() : null;
            switch (op)
            {
                case "in": return LooseIn(actual, expected);
                case "notIn": return !LooseIn(actual, expected);
                case "contains": return Str() is { } c && c.IndexOf(Js.ToJsString(expected), StringComparison.Ordinal) >= 0;
                case "startsWith": return Str() is { } s && s.StartsWith(Js.ToJsString(expected), StringComparison.Ordinal);
                case "endsWith": return Str() is { } e && e.EndsWith(Js.ToJsString(expected), StringComparison.Ordinal);
                case "matches":
                    if (Str() is not { } text) return false;
                    var re = JsRegex(Js.ToJsString(expected));
                    if (re is null) return false;
                    try
                    {
                        return re.IsMatch(text);
                    }
                    catch (RegexMatchTimeoutException)
                    {
                        return false;
                    }
                case "lt": return Js.ToNumber(actual) < Js.ToNumber(expected);
                case "lte": return Js.ToNumber(actual) <= Js.ToNumber(expected);
                case "gt": return Js.ToNumber(actual) > Js.ToNumber(expected);
                case "gte": return Js.ToNumber(actual) >= Js.ToNumber(expected);
                case "semverEq":
                case "semverLt":
                case "semverGt":
                    var x = ParseSemver(actual);
                    var y = ParseSemver(expected);
                    if (x is null || y is null) return false;
                    var cmp = CmpSemver(x, y);
                    return op == "semverEq" ? cmp == 0 : op == "semverLt" ? cmp < 0 : cmp > 0;
                case "exists": return !Js.IsNullish(actual);
                default: return false;
            }
        }

        private static List<JsonElement> List(JsonElement? v)
        {
            if (v is { ValueKind: JsonValueKind.Array } a) return a.EnumerateArray().ToList();
            throw new MalformedException();
        }

        private static JsonElement Obj(JsonElement? v)
        {
            if (v is { ValueKind: JsonValueKind.Object } o) return o;
            throw new MalformedException();
        }

        private static string? OpName(JsonElement? op) => op is { ValueKind: JsonValueKind.String } s ? s.GetString() : null;

        private static bool ClauseMatches(JsonElement clause, JsonElement ctx)
        {
            var op = OpName(Get(clause, "op"));
            var actual = Attr(ctx, Js.ToJsString(Get(clause, "attribute")));
            bool result;
            if (op == "exists")
            {
                result = MatchOne("exists", actual, null);
            }
            else if (actual is null)
            {
                result = op == "notIn";
            }
            else
            {
                var values = actual.Value.ValueKind == JsonValueKind.Array
                    ? actual.Value.EnumerateArray().Select(e => (JsonElement?)e).ToList()
                    : new List<JsonElement?> { actual };
                var expected = List(Get(clause, "values"));
                if (op == "notIn")
                {
                    result = values.All(a => expected.All(v => MatchOne("notIn", a, v)));
                }
                else
                {
                    // arrays in context match if any element matches any value
                    result = values.Any(a => expected.Any(v => MatchOne(op, a, v)));
                }
            }
            return Js.Truthy(Get(clause, "negate")) ? !result : result;
        }

        private static (JsonElement? Variation, bool InRollout) ResolveServe(JsonElement? serveValue, JsonElement flag, JsonElement ctx)
        {
            var serve = Obj(serveValue);
            if (serve.TryGetProperty("variation", out var fixedVariation)) return (fixedVariation, false);
            var rollout = List(Get(serve, "rollout"));
            var total = 0.0;
            foreach (var w in rollout) total += Js.Max0(Get(Obj(w), "weight"));
            if (total <= 0) return (null, false);
            var byValue = Get(serve, "bucketBy");
            var by = Js.IsNullish(byValue) ? "key" : Js.ToJsString(byValue);
            var bv = Attr(ctx, by);
            var bucketValue = Js.IsNullish(bv) ? Js.ToJsString(Attr(ctx, "key")) : Js.ToJsString(bv);
            var seedValue = Coalesce(Get(serve, "seed"), Get(flag, "salt"), Get(flag, "key"));
            var b = Hashing.Bucket(Js.ToJsString(seedValue), bucketValue) * total;
            var acc = 0.0;
            foreach (var w in rollout)
            {
                acc += Js.Max0(Get(w, "weight"));
                if (b < acc) return (Get(w, "variation"), true);
            }
            if (rollout.Count == 0) throw new MalformedException();
            return (Get(rollout[rollout.Count - 1], "variation"), true);
        }

        private static JsonElement? Coalesce(params JsonElement?[] values)
        {
            foreach (var v in values) if (!Js.IsNullish(v)) return v;
            return values[values.Length - 1];
        }

        private static int? Version(JsonElement flag)
        {
            var v = Get(Get(flag, "config"), "version");
            if (v is not { ValueKind: JsonValueKind.Number } n) return null;
            var d = Js.GetNumber(n);
            return d >= int.MinValue && d <= int.MaxValue ? (int)d : (int?)null;
        }

        private static string Key(JsonElement flag) => Js.ToJsString(Get(flag, "key"));

        private static EvalResult Result(JsonElement flag, JsonElement? variationKey, EvalReason reason, JsonElement? fallback)
        {
            foreach (var v in List(Get(flag, "variations")))
            {
                var vk = Get(v, "key");
                if (Js.StrictEquals(vk, variationKey))
                {
                    // A variation with no value serves undefined in JS, which JSON turns into null.
                    var value = Get(v, "value") ?? JsonNull;
                    return new EvalResult(Key(flag), value, Js.ToJsString(vk), reason, Version(flag));
                }
            }
            return new EvalResult(Key(flag), fallback, null, EvalReason.Error(EvalErrorKind.MalformedFlag), Version(flag));
        }

        /// <summary>JS <c>Object.entries</c> order: integer-like keys ascending, then insertion order.</summary>
        private static IEnumerable<JsonProperty> Entries(JsonElement obj)
        {
            var ints = new List<(uint, JsonProperty)>();
            var rest = new List<JsonProperty>();
            foreach (var p in obj.EnumerateObject())
            {
                if (uint.TryParse(p.Name, NumberStyles.None, CultureInfo.InvariantCulture, out var i) && i < uint.MaxValue &&
                    i.ToString(CultureInfo.InvariantCulture) == p.Name)
                    ints.Add((i, p));
                else rest.Add(p);
            }
            return ints.OrderBy(t => t.Item1).Select(t => t.Item2).Concat(rest);
        }

        private static string? RuleId(JsonElement? id) => Js.IsNullish(id) ? null : Js.ToJsString(id);

        /// <summary>
        /// Evaluates one flag (a <c>FlagSnapshot</c> from <c>/sdk/v1/flags</c>) for one context. Pure and
        /// synchronous. Never throws: a flag that can't be evaluated returns <paramref name="fallback"/> with an
        /// <c>ERROR</c> / <c>MALFORMED_FLAG</c> reason.
        /// </summary>
        public static EvalResult Evaluate(JsonElement? flag, JsonElement context, JsonElement? fallback = null)
        {
            if (flag is null || flag.Value.ValueKind == JsonValueKind.Null || flag.Value.ValueKind == JsonValueKind.Undefined)
                return new EvalResult("", fallback, null, EvalReason.Error(EvalErrorKind.FlagNotFound), null);
            var f = flag.Value;
            try
            {
                var cfg = Obj(Get(f, "config"));
                if (!Js.Truthy(Get(cfg, "enabled")))
                    return Result(f, Get(cfg, "offVariation"), new EvalReason(EvalReasonKind.Off), fallback);

                var targets = Get(cfg, "targets");
                if (!Js.IsNullish(targets))
                {
                    var key = Attr(context, "key");
                    foreach (var e in Entries(Obj(targets)))
                    {
                        if (List(e.Value).Any(k => Js.StrictEquals(k, key)))
                            return Result(f, Parse(JsonSerializer.Serialize(e.Name)), new EvalReason(EvalReasonKind.TargetMatch), fallback);
                    }
                }

                var rules = Get(cfg, "rules");
                if (!Js.IsNullish(rules))
                {
                    foreach (var ruleValue in List(rules))
                    {
                        var rule = Obj(ruleValue);
                        if (List(Get(rule, "clauses")).All(c => ClauseMatches(Obj(c), context)))
                        {
                            var (variation, inRollout) = ResolveServe(Get(rule, "serve"), f, context);
                            return Result(f, variation, new EvalReason(EvalReasonKind.RuleMatch, RuleId(Get(rule, "id")), inRollout), fallback);
                        }
                    }
                }

                var fall = ResolveServe(Get(cfg, "fallthrough"), f, context);
                return Result(f, fall.Variation, new EvalReason(EvalReasonKind.Fallthrough, inRollout: fall.InRollout), fallback);
            }
            catch (Exception ex) when (ex is MalformedException || ex is InvalidOperationException || ex is FormatException ||
                                       ex is ArgumentException || ex is IndexOutOfRangeException || ex is OverflowException)
            {
                var key = Get(f, "key") is { ValueKind: JsonValueKind.String } k ? k.GetString()! : "";
                return new EvalResult(key, fallback, null, EvalReason.Error(EvalErrorKind.MalformedFlag), null);
            }
        }

        /// <summary>Evaluates one flag for one context.</summary>
        public static EvalResult Evaluate(JsonElement? flag, EvalContext context, JsonElement? fallback = null) =>
            Evaluate(flag, context.ToJsonElement(), fallback);
    }
}
