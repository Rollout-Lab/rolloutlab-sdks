using System;
using System.Text.Json;

namespace RolloutLab.Internal
{
    /// <summary>Converts a flag's JSON value to the type the caller asked for.</summary>
    internal static class TypedValue
    {
        /// <summary>Types that take any JSON value, so the JS "same typeof as the fallback" check doesn't apply.</summary>
        public static bool AcceptsAnyJson<T>() =>
            typeof(T) == typeof(object) || typeof(T) == typeof(JsonElement) || typeof(T) == typeof(JsonElement?) ||
            typeof(T).FullName == "System.Text.Json.Nodes.JsonNode";

        /// <summary>camelCase JSON to PascalCase properties, like ASP.NET Core.</summary>
        public static readonly JsonSerializerOptions WebDefaults = new JsonSerializerOptions(JsonSerializerDefaults.Web);

        public static bool TryConvert<T>(JsonElement value, out T result, JsonSerializerOptions? options = null)
        {
            result = default!;
            var t = Nullable.GetUnderlyingType(typeof(T)) ?? typeof(T);
            try
            {
                if (t == typeof(JsonElement))
                {
                    result = (T)(object)value.Clone();
                    return true;
                }
                if (t == typeof(object))
                {
                    result = (T)Natural(value)!;
                    return true;
                }
                if (value.ValueKind == JsonValueKind.Null)
                {
                    // null only fits a nullable target
                    if (default(T) is null)
                    {
                        result = default!;
                        return true;
                    }
                    return false;
                }
                if (t == typeof(bool))
                {
                    if (value.ValueKind != JsonValueKind.True && value.ValueKind != JsonValueKind.False) return false;
                    result = (T)(object)value.GetBoolean();
                    return true;
                }
                if (t == typeof(string))
                {
                    if (value.ValueKind != JsonValueKind.String) return false;
                    result = (T)(object)value.GetString()!;
                    return true;
                }
                if (t == typeof(double))
                {
                    if (value.ValueKind != JsonValueKind.Number) return false;
                    result = (T)(object)Js.GetNumber(value);
                    return true;
                }
                if (IsNumeric(t) && value.ValueKind != JsonValueKind.Number) return false;
                var converted = value.Deserialize<T>(options ?? WebDefaults);
                if (converted is null && default(T) is not null) return false;
                result = converted!;
                return true;
            }
            catch (Exception e) when (e is JsonException || e is InvalidOperationException || e is NotSupportedException || e is FormatException || e is OverflowException)
            {
                return false;
            }
        }

        /// <summary>The JS <c>typeof</c> a CLR fallback would have once serialized.</summary>
        public static string TypeOf(object? value) => value switch
        {
            null => "object",
            bool _ => "boolean",
            string _ => "string",
            JsonElement e => Js.TypeOf(e.ValueKind == JsonValueKind.Undefined ? Evaluator.JsonNull : e),
            _ when IsNumeric(value.GetType()) || value is double => "number",
            _ => "object",
        };

        private static bool IsNumeric(Type t) =>
            t == typeof(int) || t == typeof(long) || t == typeof(float) || t == typeof(decimal) || t == typeof(short) ||
            t == typeof(byte) || t == typeof(uint) || t == typeof(ulong) || t == typeof(ushort) || t == typeof(sbyte);

        /// <summary>bool, string, double, null, or a JsonElement for objects and arrays.</summary>
        public static object? Natural(JsonElement value) => value.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            JsonValueKind.String => value.GetString(),
            JsonValueKind.Number => Js.GetNumber(value),
            JsonValueKind.Null => null,
            _ => value.Clone(),
        };
    }
}
