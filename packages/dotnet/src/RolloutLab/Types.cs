using System;
using System.Collections.Generic;
using System.Text;
using System.Text.Json;

namespace RolloutLab
{
    /// <summary>Why a flag returned the value it did.</summary>
    public enum EvalReasonKind
    {
        /// <summary>The flag is turned off in this environment, so it served its off variation.</summary>
        Off,
        /// <summary>The context's key is an individual target.</summary>
        TargetMatch,
        /// <summary>A targeting rule matched. See <see cref="EvalReason.RuleId"/>.</summary>
        RuleMatch,
        /// <summary>No target or rule matched, so the default rule applied.</summary>
        Fallthrough,
        /// <summary>The fallback was returned. See <see cref="EvalReason.ErrorKind"/>.</summary>
        Error,
    }

    /// <summary>What went wrong when <see cref="EvalReason.Kind"/> is <see cref="EvalReasonKind.Error"/>.</summary>
    public enum EvalErrorKind
    {
        /// <summary>No flag with that key (or flags haven't loaded yet).</summary>
        FlagNotFound,
        /// <summary>The flag couldn't be evaluated, or no context was given.</summary>
        MalformedFlag,
        /// <summary>The flag's value isn't the type that was asked for.</summary>
        WrongType,
    }

    /// <summary>The reason part of an evaluation result.</summary>
    public sealed class EvalReason : IEquatable<EvalReason>
    {
        /// <summary>Creates a reason.</summary>
        public EvalReason(EvalReasonKind kind, string? ruleId = null, bool? inRollout = null, EvalErrorKind? errorKind = null)
        {
            Kind = kind;
            RuleId = ruleId;
            InRollout = inRollout;
            ErrorKind = errorKind;
        }

        /// <summary>An <see cref="EvalReasonKind.Error"/> reason.</summary>
        public static EvalReason Error(EvalErrorKind errorKind) => new EvalReason(EvalReasonKind.Error, errorKind: errorKind);

        /// <summary>Why the flag returned its value.</summary>
        public EvalReasonKind Kind { get; }

        /// <summary>The matching rule's id, for <see cref="EvalReasonKind.RuleMatch"/>.</summary>
        public string? RuleId { get; }

        /// <summary>True when the value came from a percentage rollout (eligible for experiments).</summary>
        public bool? InRollout { get; }

        /// <summary>Set when <see cref="Kind"/> is <see cref="EvalReasonKind.Error"/>.</summary>
        public EvalErrorKind? ErrorKind { get; }

        /// <summary>The name used on the wire and in every SDK, such as <c>RULE_MATCH</c>.</summary>
        public static string Wire(EvalReasonKind kind) => kind switch
        {
            EvalReasonKind.Off => "OFF",
            EvalReasonKind.TargetMatch => "TARGET_MATCH",
            EvalReasonKind.RuleMatch => "RULE_MATCH",
            EvalReasonKind.Fallthrough => "FALLTHROUGH",
            _ => "ERROR",
        };

        /// <summary>The name used on the wire and in every SDK, such as <c>WRONG_TYPE</c>.</summary>
        public static string Wire(EvalErrorKind kind) => kind switch
        {
            EvalErrorKind.FlagNotFound => "FLAG_NOT_FOUND",
            EvalErrorKind.WrongType => "WRONG_TYPE",
            _ => "MALFORMED_FLAG",
        };

        internal static EvalReason FromJson(JsonElement json)
        {
            if (json.ValueKind != JsonValueKind.Object) return Error(EvalErrorKind.MalformedFlag);
            var kind = EvalReasonKind.Error;
            string? ruleId = null;
            bool? inRollout = null;
            EvalErrorKind? errorKind = null;
            if (json.TryGetProperty("kind", out var k) && k.ValueKind == JsonValueKind.String)
            {
                kind = k.GetString() switch
                {
                    "OFF" => EvalReasonKind.Off,
                    "TARGET_MATCH" => EvalReasonKind.TargetMatch,
                    "RULE_MATCH" => EvalReasonKind.RuleMatch,
                    "FALLTHROUGH" => EvalReasonKind.Fallthrough,
                    _ => EvalReasonKind.Error,
                };
            }
            if (json.TryGetProperty("ruleId", out var r) && r.ValueKind == JsonValueKind.String) ruleId = r.GetString();
            if (json.TryGetProperty("inRollout", out var ir) && (ir.ValueKind == JsonValueKind.True || ir.ValueKind == JsonValueKind.False)) inRollout = ir.GetBoolean();
            if (json.TryGetProperty("errorKind", out var e) && e.ValueKind == JsonValueKind.String)
            {
                errorKind = e.GetString() switch
                {
                    "FLAG_NOT_FOUND" => EvalErrorKind.FlagNotFound,
                    "WRONG_TYPE" => EvalErrorKind.WrongType,
                    "MALFORMED_FLAG" => EvalErrorKind.MalformedFlag,
                    _ => null,
                };
            }
            if (kind == EvalReasonKind.Error && errorKind is null) errorKind = EvalErrorKind.MalformedFlag;
            return new EvalReason(kind, ruleId, inRollout, errorKind);
        }

        /// <summary>The reason as JSON, in the same shape every Rollout Lab SDK and the API use.</summary>
        public string ToJson()
        {
            var sb = new StringBuilder("{\"kind\":\"").Append(Wire(Kind)).Append('"');
            if (RuleId != null) sb.Append(",\"ruleId\":").Append(JsonSerializer.Serialize(RuleId));
            if (InRollout != null) sb.Append(",\"inRollout\":").Append(InRollout.Value ? "true" : "false");
            if (ErrorKind != null) sb.Append(",\"errorKind\":\"").Append(Wire(ErrorKind.Value)).Append('"');
            return sb.Append('}').ToString();
        }

        /// <summary>For logs: the kind, then the rule id or error kind, then <c>rollout</c> when it came from
        /// a percentage rollout. For example <c>RULE_MATCH paid-plans</c> or <c>FALLTHROUGH rollout</c>.</summary>
        public override string ToString()
        {
            var parts = new List<string> { Wire(Kind) };
            if (RuleId != null) parts.Add(RuleId);
            if (ErrorKind != null) parts.Add(Wire(ErrorKind.Value));
            if (InRollout == true) parts.Add("rollout");
            return string.Join(" ", parts);
        }

        /// <inheritdoc />
        public bool Equals(EvalReason? other) =>
            other != null && Kind == other.Kind && RuleId == other.RuleId && InRollout == other.InRollout && ErrorKind == other.ErrorKind;

        /// <inheritdoc />
        public override bool Equals(object? obj) => Equals(obj as EvalReason);

        /// <inheritdoc />
        public override int GetHashCode() => (Kind, RuleId, InRollout, ErrorKind).GetHashCode();
    }

    /// <summary>A flag's value for one context, with the variation and the reason.</summary>
    /// <typeparam name="T">The type that was asked for.</typeparam>
    public sealed class EvalDetail<T>
    {
        /// <summary>Creates a result.</summary>
        public EvalDetail(string flagKey, T value, string? variation, EvalReason reason, int? version = null)
        {
            FlagKey = flagKey;
            Value = value;
            Variation = variation;
            Reason = reason;
            Version = version;
        }

        /// <summary>The flag's key.</summary>
        public string FlagKey { get; }

        /// <summary>The served value, or the fallback when <see cref="Reason"/> is an error.</summary>
        public T Value { get; }

        /// <summary>The served variation's key, or null when the fallback was returned.</summary>
        public string? Variation { get; }

        /// <summary>Why the flag returned this value.</summary>
        public EvalReason Reason { get; }

        /// <summary>The flag config version this result came from, when known.</summary>
        public int? Version { get; }

        /// <inheritdoc />
        public override string ToString() => $"{FlagKey} = {Value} ({Reason})";
    }

    /// <summary>Raised after a fetch changes one or more flags.</summary>
    public sealed class FlagsChangedEventArgs : EventArgs
    {
        /// <summary>Creates the event arguments.</summary>
        public FlagsChangedEventArgs(IReadOnlyList<string> keys) => Keys = keys;

        /// <summary>The keys of the flags whose rules or values changed.</summary>
        public IReadOnlyList<string> Keys { get; }
    }
}
