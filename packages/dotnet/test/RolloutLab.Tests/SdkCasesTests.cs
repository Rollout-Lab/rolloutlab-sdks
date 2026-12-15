// Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts).
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace RolloutLab.Tests
{
    public class SdkCasesTests
    {
        private static readonly JsonElement Cases = Load();

        private static JsonElement Load()
        {
            var path = Path.Combine(AppContext.BaseDirectory, "fixtures", "sdk_cases.json");
            using var doc = JsonDocument.Parse(File.ReadAllText(path));
            return doc.RootElement.Clone();
        }

        private static IEnumerable<object[]> Rows(string group) =>
            Cases.GetProperty(group).EnumerateArray().Select((c, i) => new object[] { i, Describe(group, c) });

        private static string Describe(string group, JsonElement c) => group switch
        {
            "evaluations" => c.GetProperty("name").GetString()!,
            "hash" => JsonSerializer.Serialize(c.GetProperty("input").GetString()),
            _ => $"{c.GetProperty("seed")} / {c.GetProperty("value")}",
        };

        public static IEnumerable<object[]> HashCases() => Rows("hash");
        public static IEnumerable<object[]> BucketCases() => Rows("bucket");
        public static IEnumerable<object[]> EvaluationCases() => Rows("evaluations");

        [Fact]
        public void SuiteVersion() => Assert.Equal(1, Cases.GetProperty("version").GetInt32());

        [Fact]
        public void HasEveryGroup()
        {
            Assert.True(Cases.GetProperty("hash").GetArrayLength() > 10);
            Assert.True(Cases.GetProperty("bucket").GetArrayLength() > 10);
            Assert.True(Cases.GetProperty("evaluations").GetArrayLength() > 100);
        }

        [Theory]
        [MemberData(nameof(HashCases))]
        public void Hash32(int index, string name)
        {
            _ = name;
            var c = Cases.GetProperty("hash")[index];
            Assert.Equal(c.GetProperty("hash32").GetUInt32(), Hashing.Hash32(c.GetProperty("input").GetString()!));
        }

        [Theory]
        [MemberData(nameof(BucketCases))]
        public void Bucket(int index, string name)
        {
            _ = name;
            var c = Cases.GetProperty("bucket")[index];
            Assert.Equal(c.GetProperty("bucket").GetDouble(), Hashing.Bucket(c.GetProperty("seed").GetString()!, c.GetProperty("value").GetString()!));
        }

        [Theory]
        [MemberData(nameof(EvaluationCases))]
        public void Evaluate(int index, string name)
        {
            _ = name;
            var c = Cases.GetProperty("evaluations")[index];
            JsonElement? flag = c.TryGetProperty("flag", out var f) && f.ValueKind != JsonValueKind.Null ? f : null;
            JsonElement? fallback = c.TryGetProperty("fallback", out var fb) ? fb : null;
            var r = Evaluator.Evaluate(flag, c.GetProperty("context"), fallback);
            var actual = new JsonObject
            {
                ["value"] = r.Value is null ? null : JsonNode.Parse(r.Value.Value.GetRawText()),
                ["variation"] = r.Variation,
                ["reason"] = JsonNode.Parse(r.Reason.ToJson()),
            };
            var expected = JsonNode.Parse(c.GetProperty("expected").GetRawText());
            Assert.True(JsonNode.DeepEquals(expected, actual), $"expected {expected!.ToJsonString()}\n  actual {actual.ToJsonString()}");
        }
    }
}
