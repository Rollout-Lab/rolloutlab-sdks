using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Xunit;

namespace RolloutLab.Tests
{
    /// <summary>Answers SDK requests from memory and records what was sent.</summary>
    internal sealed class FakeApi : HttpMessageHandler
    {
        public string FlagsJson = Ruleset(1);
        public string EvaluateJson = "{\"results\":{}}";
        public HttpStatusCode EventsStatus = HttpStatusCode.Accepted;
        public string? ETag;
        public readonly ConcurrentQueue<(string Method, string Path, string Body, Dictionary<string, string> Headers)> Requests = new();

        public static string Ruleset(int version, bool newRankingOn = true) => @"{""flags"":[
          {""key"":""new-checkout"",""kind"":""boolean"",""variations"":[{""key"":""on"",""value"":true},{""key"":""off"",""value"":false}],
           ""config"":{""enabled"":true,""offVariation"":""off"",""version"":" + version + @",""targets"":{""on"":[""vip""]},
             ""rules"":[{""id"":""pro"",""clauses"":[{""attribute"":""plan"",""op"":""in"",""values"":[""pro""]}],""serve"":{""variation"":""on""}}],
             ""fallthrough"":{""variation"":""off""}}},
          {""key"":""layout"",""kind"":""string"",""variations"":[{""key"":""a"",""value"":""classic""},{""key"":""b"",""value"":""one-page""}],
           ""config"":{""enabled"":true,""offVariation"":""a"",""version"":1,""fallthrough"":{""rollout"":[{""variation"":""a"",""weight"":0},{""variation"":""b"",""weight"":100}]}}},
          {""key"":""limits"",""kind"":""json"",""variations"":[{""key"":""v1"",""value"":{""max"":5,""tags"":[""x""]}},{""key"":""v2"",""value"":{""max"":10,""tags"":[]}}],
           ""config"":{""enabled"":true,""offVariation"":""v1"",""version"":1,""fallthrough"":{""variation"":""v1""}}},
          {""key"":""ratio"",""kind"":""number"",""variations"":[{""key"":""low"",""value"":0.25},{""key"":""high"",""value"":3}],
           ""config"":{""enabled"":" + (newRankingOn ? "true" : "false") + @",""offVariation"":""high"",""version"":1,""fallthrough"":{""variation"":""low""}}}
        ]}";

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content == null ? "" : await request.Content.ReadAsStringAsync(cancellationToken);
            var headers = request.Headers.ToDictionary(h => h.Key.ToLowerInvariant(), h => string.Join(",", h.Value));
            Requests.Enqueue((request.Method.Method, request.RequestUri!.AbsolutePath, body, headers));
            var path = request.RequestUri!.AbsolutePath;
            if (path == "/sdk/v1/flags")
            {
                if (ETag != null && headers.TryGetValue("if-none-match", out var inm) && inm == ETag) return new HttpResponseMessage(HttpStatusCode.NotModified);
                var res = Json(FlagsJson);
                if (ETag != null) res.Headers.TryAddWithoutValidation("ETag", ETag);
                return res;
            }
            if (path == "/sdk/v1/evaluate") return Json(EvaluateJson);
            if (path == "/sdk/v1/events") return new HttpResponseMessage(EventsStatus);
            return new HttpResponseMessage(HttpStatusCode.NotFound);
        }

        private static HttpResponseMessage Json(string body) =>
            new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

        public List<JsonElement> SentEvents() => Requests.Where(r => r.Path == "/sdk/v1/events")
            .SelectMany(r => JsonDocument.Parse(r.Body).RootElement.GetProperty("events").EnumerateArray().Select(e => e.Clone())).ToList();
    }

    public class ClientTests
    {
        private static RolloutLabClient Local(FakeApi api, Action<RolloutLabOptions>? configure = null)
        {
            var o = new RolloutLabOptions { SdkKey = "rl_srv_test", BaseUrl = "https://api.test/", PollInterval = TimeSpan.Zero, FlushInterval = TimeSpan.Zero };
            configure?.Invoke(o);
            return new RolloutLabClient(o, new HttpClient(api));
        }

        [Fact]
        public async Task LocalModeEvaluatesInProcess()
        {
            var api = new FakeApi();
            await using var flags = Local(api);
            Assert.Equal(EvaluationMode.Local, flags.Mode);
            await flags.ReadyAsync();
            Assert.True(flags.Initialized);

            var free = new EvalContext("u1") { ["plan"] = "free" };
            var pro = EvalContext.From(new { key = "u2", plan = "pro" });
            Assert.False(flags.IsEnabled("new-checkout", free));
            Assert.True(flags.IsEnabled("new-checkout", pro));
            Assert.True(flags.IsEnabled("new-checkout", new EvalContext("vip")));
            Assert.Equal("one-page", flags.String("layout", "classic", free));
            Assert.Equal(0.25, flags.Number("ratio", 1, free));

            var d = flags.Detail("new-checkout", false, pro);
            Assert.Equal(EvalReasonKind.RuleMatch, d.Reason.Kind);
            Assert.Equal("pro", d.Reason.RuleId);
            Assert.Equal("on", d.Variation);
            Assert.Equal(1, d.Version);
            Assert.Equal("RULE_MATCH pro", d.Reason.ToString());
            Assert.Equal("FALLTHROUGH rollout", flags.Detail("layout", "x", free).Reason.ToString());

            var req = api.Requests.First();
            Assert.Equal("/sdk/v1/flags", req.Path);
            Assert.Equal("rl_srv_test", req.Headers["x-rolloutlab-key"]);
            Assert.StartsWith("RolloutLab.NET/", req.Headers["user-agent"]);
        }

        private sealed record Limits(int Max, List<string> Tags);

        [Fact]
        public async Task JsonFlagsDeserialize()
        {
            await using var flags = Local(new FakeApi());
            await flags.ReadyAsync();
            var u = new EvalContext("u1");
            var limits = flags.Json("limits", new Limits(1, new List<string>()), u);
            Assert.Equal(5, limits.Max);
            Assert.Equal(new[] { "x" }, limits.Tags);
            Assert.Equal(5, flags.Json("limits", default(JsonElement), u).GetProperty("max").GetInt32());
            Assert.Equal(5, flags.Json<Dictionary<string, JsonElement>>("limits", new(), u)["max"].GetInt32());
            Assert.Equal(5, flags.Json<System.Text.Json.Nodes.JsonNode?>("limits", null, u)!["max"]!.GetValue<int>());
            Assert.Equal(3, flags.Variation("ratio", 0, EvalContext.From(new { key = "u" })) + 3); // 0.25 isn't an int: fallback 0
            Assert.Equal(EvalErrorKind.WrongType, flags.Detail("ratio", 0, u).Reason.ErrorKind);
            Assert.Equal(0.25, (double)flags.Variation<object?>("ratio", null, u)!);
            var all = flags.All(u);
            Assert.Equal(4, all.Count);
            Assert.Equal("one-page", all["layout"].GetString());
        }

        [Fact]
        public async Task ErrorsReturnTheFallbackWithAReason()
        {
            await using var flags = Local(new FakeApi());
            await flags.ReadyAsync();
            var u = new EvalContext("u1");
            var missing = flags.Detail("nope", "fb", u);
            Assert.Equal("fb", missing.Value);
            Assert.Equal(EvalErrorKind.FlagNotFound, missing.Reason.ErrorKind);
            Assert.Null(missing.Variation);

            var wrong = flags.Detail("layout", false, u);
            Assert.False(wrong.Value);
            Assert.Equal(EvalReasonKind.Error, wrong.Reason.Kind);
            Assert.Equal(EvalErrorKind.WrongType, wrong.Reason.ErrorKind);

            // local mode with no context
            var noCtx = flags.Detail("layout", "fb");
            Assert.Equal("fb", noCtx.Value);
            Assert.Equal(EvalErrorKind.MalformedFlag, noCtx.Reason.ErrorKind);
        }

        [Fact]
        public async Task BootstrapServesUntilFlagsLoad()
        {
            var api = new FakeApi { FlagsJson = "not json" };
            var errors = new List<Exception>();
            await using var flags = Local(api, o =>
            {
                o.Bootstrap = new Dictionary<string, object?> { ["new-checkout"] = true, ["layout"] = "boot" };
                o.OnError = errors.Add;
            });
            await flags.ReadyAsync();
            Assert.False(flags.Initialized);
            Assert.Single(errors);
            Assert.IsType<RolloutLabException>(errors[0]);
            var u = new EvalContext("u1");
            Assert.True(flags.IsEnabled("new-checkout", u));
            Assert.Equal("boot", flags.String("layout", "fb", u));
            Assert.Equal("fb", flags.String("other", "fb", u));
        }

        [Fact]
        public async Task PollingUsesETagsAndReportsChanges()
        {
            var api = new FakeApi { ETag = "\"v1\"" };
            await using var flags = Local(api);
            await flags.ReadyAsync();
            var changes = new List<IReadOnlyList<string>>();
            using var sub = flags.OnChange(changes.Add);

            await flags.RefreshAsync(); // 304
            Assert.Empty(changes);
            Assert.Equal("\"v1\"", api.Requests.Last().Headers["if-none-match"]);

            api.ETag = "\"v2\"";
            api.FlagsJson = FakeApi.Ruleset(2);
            await flags.RefreshAsync();
            Assert.Equal(new[] { "new-checkout" }, changes.Single());

            sub.Dispose();
            api.ETag = "\"v3\"";
            api.FlagsJson = FakeApi.Ruleset(3);
            await flags.RefreshAsync();
            Assert.Single(changes);
        }

        [Fact]
        public async Task BackgroundPollingPicksUpChanges()
        {
            var api = new FakeApi();
            await using var flags = Local(api, o => o.PollInterval = TimeSpan.FromMilliseconds(30));
            await flags.ReadyAsync();
            var u = new EvalContext("u1");
            Assert.Equal(0.25, flags.Number("ratio", 1, u));
            var changed = new TaskCompletionSource<bool>();
            flags.FlagsChanged += (_, e) => changed.TrySetResult(true);
            api.FlagsJson = FakeApi.Ruleset(1, newRankingOn: false).Replace("\"version\":1,\"fallthrough\":{\"variation\":\"low\"}", "\"version\":2,\"fallthrough\":{\"variation\":\"low\"}");
            Assert.Same(changed.Task, await Task.WhenAny(changed.Task, Task.Delay(5000)));
            Assert.Equal(3, flags.Number("ratio", 1, u));
        }

        [Fact]
        public async Task EventsAreBatchedAndSentOnClose()
        {
            var api = new FakeApi();
            var flags = Local(api);
            await flags.ReadyAsync();
            var u = new EvalContext("u1") { ["plan"] = "free" };
            flags.IsEnabled("new-checkout", u);
            flags.IsEnabled("new-checkout", u);
            flags.String("layout", "x", u);
            flags.Track("checkout.completed", 49, u);
            flags.Track("signup", context: u);
            await flags.CloseAsync();
            await flags.CloseAsync(); // idempotent

            var events = api.SentEvents();
            var types = events.Select(e => e.GetProperty("type").GetString()).ToList();
            Assert.Equal(1, types.Count(t => t == "evaluation"));   // new-checkout (not a rollout), deduped
            Assert.Equal(1, types.Count(t => t == "exposure"));     // layout came from a rollout
            Assert.Equal(2, types.Count(t => t == "track"));
            Assert.Equal(2, types.Count(t => t == "summary"));
            var summary = events.Single(e => e.GetProperty("type").GetString() == "summary" && e.GetProperty("flagKey").GetString() == "new-checkout");
            Assert.Equal(2, summary.GetProperty("value").GetInt32());
            Assert.Equal("off", summary.GetProperty("variation").GetString());
            var track = events.First(e => e.GetProperty("type").GetString() == "track");
            Assert.Equal("checkout.completed", track.GetProperty("metric").GetString());
            Assert.Equal(49, track.GetProperty("value").GetDouble());
            Assert.Equal("u1", track.GetProperty("contextKey").GetString());
            Assert.True(track.GetProperty("ts").GetInt64() > 1_700_000_000_000);
            Assert.False(events.Last().TryGetProperty("metric", out _) && events.Last().GetProperty("type").GetString() != "track");
        }

        [Fact]
        public async Task FailedFlushKeepsEvents()
        {
            var api = new FakeApi { EventsStatus = HttpStatusCode.InternalServerError };
            await using var flags = Local(api);
            await flags.ReadyAsync();
            flags.Track("m", 1, new EvalContext("u"));
            var ex = await Assert.ThrowsAsync<RolloutLabException>(() => flags.FlushAsync());
            Assert.Equal(500, ex.StatusCode);
            api.EventsStatus = HttpStatusCode.Accepted;
            await flags.FlushAsync();
            Assert.Equal(2, api.Requests.Count(r => r.Path == "/sdk/v1/events"));
            Assert.Equal("m", JsonDocument.Parse(api.Requests.Last().Body).RootElement.GetProperty("events")[0].GetProperty("metric").GetString());
        }

        [Fact]
        public async Task RemoteModeAsksTheApi()
        {
            var api = new FakeApi
            {
                EvaluateJson = @"{""results"":{
                  ""new-checkout"":{""flagKey"":""new-checkout"",""value"":true,""variation"":""on"",""reason"":{""kind"":""RULE_MATCH"",""ruleId"":""pro"",""inRollout"":false},""version"":4},
                  ""layout"":{""flagKey"":""layout"",""value"":""one-page"",""variation"":""b"",""reason"":{""kind"":""FALLTHROUGH"",""inRollout"":true}}}}",
            };
            await using var flags = new RolloutLabClient(new RolloutLabOptions
            {
                SdkKey = "rl_cli_test",
                BaseUrl = "https://api.test",
                Context = new EvalContext("anon-1"),
                PollInterval = TimeSpan.Zero,
                FlushInterval = TimeSpan.Zero,
            }, new HttpClient(api));
            Assert.Equal(EvaluationMode.Remote, flags.Mode);
            await flags.ReadyAsync();
            Assert.True(flags.IsEnabled("new-checkout"));
            Assert.Equal("one-page", flags.String("layout", "classic"));
            var d = flags.Detail("new-checkout", false);
            Assert.Equal("pro", d.Reason.RuleId);
            Assert.Equal(4, d.Version);
            Assert.Equal(EvalErrorKind.FlagNotFound, flags.Detail("nope", false).Reason.ErrorKind);
            Assert.Equal("{\"context\":{\"key\":\"anon-1\"}}", api.Requests.First().Body);

            await flags.IdentifyAsync(new EvalContext("user-9") { ["plan"] = "pro" });
            Assert.Equal("user-9", flags.Context!.Key);
            Assert.Equal("{\"context\":{\"key\":\"user-9\",\"plan\":\"pro\"}}", api.Requests.Last().Body);
            Assert.Equal(2, flags.All().Count);
        }

        [Fact]
        public async Task ReadyWithTimeoutReturnsFalseWhenTheApiHangs()
        {
            var handler = new HangingHandler();
            await using var flags = new RolloutLabClient(new RolloutLabOptions { SdkKey = "rl_srv_x", PollInterval = TimeSpan.Zero, FlushInterval = TimeSpan.Zero }, new HttpClient(handler));
            Assert.False(await flags.ReadyAsync(TimeSpan.FromMilliseconds(50)));
            using var cts = new CancellationTokenSource(50);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => flags.ReadyAsync(cts.Token));
            Assert.False(flags.IsEnabled("x", new EvalContext("u")));
        }

        private sealed class HangingHandler : HttpMessageHandler
        {
            protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            {
                await Task.Delay(Timeout.Infinite, cancellationToken);
                throw new InvalidOperationException();
            }
        }

        [Fact]
        public void ContextsBuildJson()
        {
            var c = new EvalContext("u1") { ["plan"] = "pro", ["age"] = 31, ["account"] = new { id = "a1", tier = 2 } };
            Assert.Equal("{\"key\":\"u1\",\"plan\":\"pro\",\"age\":31,\"account\":{\"id\":\"a1\",\"tier\":2}}", c.ToJson());
            Assert.Equal("u1", c.Key);
            c["key"] = "u2";
            Assert.Equal("u2", c.Key);
            var j = EvalContext.FromJson("{\"key\":\"x\",\"n\":1}");
            Assert.Equal("x", j.Key);
            j["n"] = 2;
            Assert.Equal("{\"key\":\"x\",\"n\":2}", j.ToJson());
            Assert.Throws<ArgumentException>(() => EvalContext.From(5));
            Assert.Throws<ArgumentException>(() => new RolloutLabClient(""));
        }

        [Fact]
        public async Task AddRolloutLabRegistersTheClientAndHostedService()
        {
            var api = new FakeApi();
            var services = new ServiceCollection();
            services.AddRolloutLab(o =>
            {
                o.SdkKey = "rl_srv_di";
                o.Client.BaseUrl = "https://api.test";
                o.Client.PollInterval = TimeSpan.Zero;
                o.Client.FlushInterval = TimeSpan.Zero;
            });
            services.AddHttpClient(RolloutLabServiceCollectionExtensions.HttpClientName).ConfigurePrimaryHttpMessageHandler(() => api);
            await using var sp = services.BuildServiceProvider();
            var client = sp.GetRequiredService<IRolloutLabClient>();
            Assert.Same(client, sp.GetRequiredService<RolloutLabClient>());
            var hosted = sp.GetServices<IHostedService>().OfType<RolloutLabHostedService>().Single();
            await hosted.StartAsync(CancellationToken.None);
            Assert.True(client.Initialized);
            Assert.True(client.IsEnabled("new-checkout", new EvalContext("vip")));
            await hosted.StopAsync(CancellationToken.None);
            Assert.Contains(api.Requests, r => r.Path == "/sdk/v1/events");
        }
    }
}
