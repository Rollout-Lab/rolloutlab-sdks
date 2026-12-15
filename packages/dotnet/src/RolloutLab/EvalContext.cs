using System;
using System.Collections.Generic;
using System.Text.Json;
using RolloutLab.Internal;

namespace RolloutLab
{
    /// <summary>
    /// The thing being evaluated: a user, device, account or request.
    /// </summary>
    /// <remarks>
    /// <c>key</c> is required and is what percentage rollouts bucket on by default. Any other attribute (<c>plan</c>,
    /// <c>country</c>, <c>appVersion</c>, nested objects for dotted paths such as <c>account.plan</c>) can be used in
    /// targeting rules. Attribute names are case-sensitive and values must serialize to JSON.
    /// <code>
    /// var user = new EvalContext("user-42") { ["plan"] = "pro", ["country"] = "DE" };
    /// var same = EvalContext.From(new { key = "user-42", plan = "pro", country = "DE" });
    /// </code>
    /// </remarks>
    public sealed class EvalContext
    {
        private readonly Dictionary<string, object?> _attributes = new Dictionary<string, object?>(StringComparer.Ordinal);
        private JsonElement? _json;

        /// <summary>Creates a context with a key. Add attributes with the indexer.</summary>
        public EvalContext(string key)
        {
            if (key is null) throw new ArgumentNullException(nameof(key));
            _attributes["key"] = key;
        }

        private EvalContext(JsonElement json)
        {
            _json = json;
        }

        /// <summary>The context's key: a stable id such as a user id.</summary>
        public string Key => Js.ToJsString(Lookup("key"));

        /// <summary>Gets or sets an attribute. Setting <c>"key"</c> changes the key.</summary>
        public object? this[string attribute]
        {
            get
            {
                if (_json is null) return _attributes.TryGetValue(attribute, out var v) ? v : null;
                var e = Lookup(attribute);
                return e;
            }
            set
            {
                if (_json is not null)
                {
                    // Switch to attribute mode, keeping what the JSON held.
                    foreach (var p in _json.Value.EnumerateObject()) _attributes[p.Name] = p.Value.Clone();
                    _json = null;
                }
                _attributes[attribute] = value;
                _cached = null;
            }
        }

        private JsonElement? _cached;

        /// <summary>A context from an object, an anonymous type or a dictionary that has a <c>key</c> property.</summary>
        public static EvalContext From(object value)
        {
            if (value is null) throw new ArgumentNullException(nameof(value));
            if (value is EvalContext c) return c;
            var json = value is JsonElement je ? je.Clone() : JsonSerializer.SerializeToElement(value, value.GetType());
            if (json.ValueKind != JsonValueKind.Object) throw new ArgumentException("A context must be a JSON object with a key.", nameof(value));
            return new EvalContext(json);
        }

        /// <summary>A context from a JSON object such as <c>{"key":"user-42","plan":"pro"}</c>.</summary>
        public static EvalContext FromJson(string json)
        {
            using var doc = JsonDocument.Parse(json);
            return From(doc.RootElement.Clone());
        }

        /// <summary>The context as a JSON object, which is what rules are evaluated against and what remote
        /// evaluation sends.</summary>
        public JsonElement ToJsonElement()
        {
            if (_json is not null) return _json.Value;
            if (_cached is null) _cached = JsonSerializer.SerializeToElement(_attributes);
            return _cached.Value;
        }

        /// <summary>The context as a JSON string.</summary>
        public string ToJson() => ToJsonElement().GetRawText();

        private JsonElement? Lookup(string name)
        {
            var json = ToJsonElement();
            return json.TryGetProperty(name, out var v) ? v : (JsonElement?)null;
        }

        /// <inheritdoc />
        public override string ToString() => ToJson();
    }
}
