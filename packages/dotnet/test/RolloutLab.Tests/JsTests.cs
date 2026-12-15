using System.Text.Json;
using RolloutLab.Internal;
using Xunit;

namespace RolloutLab.Tests
{
    public class JsTests
    {
        private static JsonElement J(string json) => JsonDocument.Parse(json).RootElement.Clone();

        [Theory]
        [InlineData(1e21, "1e+21")]
        [InlineData(1e20, "100000000000000000000")]
        [InlineData(1e-7, "1e-7")]
        [InlineData(1e-6, "0.000001")]
        [InlineData(123.456, "123.456")]
        [InlineData(0.30000000000000004, "0.30000000000000004")]
        [InlineData(100.0, "100")]
        [InlineData(-2.5, "-2.5")]
        [InlineData(1.5e300, "1.5e+300")]
        [InlineData(-0.0, "0")]
        [InlineData(5e-324, "5e-324")]
        public void NumberToString(double d, string expected) => Assert.Equal(expected, Js.NumberToString(d));

        [Theory]
        [InlineData("\"0x1F\"", 31)]
        [InlineData("\"0b101\"", 5)]
        [InlineData("\"0o17\"", 15)]
        [InlineData("\" 12 \"", 12)]
        [InlineData("\"\"", 0)]
        [InlineData("\"1e3\"", 1000)]
        [InlineData("\".5\"", 0.5)]
        [InlineData("\"-Infinity\"", double.NegativeInfinity)]
        [InlineData("null", 0)]
        [InlineData("true", 1)]
        [InlineData("[]", 0)]
        [InlineData("[7]", 7)]
        public void ToNumber(string json, double expected) => Assert.Equal(expected, Js.ToNumber(J(json)));

        [Theory]
        [InlineData("\"abc\"")]
        [InlineData("\"0x\"")]
        [InlineData("\"-0x10\"")]
        [InlineData("\"1_000\"")]
        [InlineData("{}")]
        [InlineData("[1,2]")]
        public void ToNumberNaN(string json) => Assert.True(double.IsNaN(Js.ToNumber(J(json))));

        [Theory]
        [InlineData("[1,null,\"a\",[2,3]]", "1,,a,2,3")]
        [InlineData("{\"a\":1}", "[object Object]")]
        [InlineData("1.0", "1")]
        [InlineData("null", "null")]
        public void ToJsString(string json, string expected) => Assert.Equal(expected, Js.ToJsString(J(json)));

        [Fact]
        public void TrimMatchesJs()
        {
            Assert.Equal("x", Js.Trim("\ufeff\u00a0\u2028 x\u3000\t"));
            Assert.Equal("\u0085x", Js.Trim("\u0085x"));
            Assert.Equal("undefined", Js.ToJsString(null));
        }
    }
}
