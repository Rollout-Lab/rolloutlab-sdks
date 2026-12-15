using System;
using System.Collections.Generic;
using System.Text.Json;

namespace RolloutLab
{
    /// <summary>How the client evaluates flags.</summary>
    public enum EvaluationMode
    {
        /// <summary>Download the ruleset and evaluate in-process. Needs a server key (<c>rl_srv_…</c>).
        /// Zero-latency reads that keep working if Rollout Lab is unreachable.</summary>
        Local,

        /// <summary>Ask the API to evaluate for the current context. Rules never leave the server. Use with a client
        /// key (<c>rl_cli_…</c>) in MAUI, Unity, WPF and other apps users can inspect.</summary>
        Remote,
    }

    /// <summary>Settings for <see cref="RolloutLabClient"/>.</summary>
    public sealed class RolloutLabOptions
    {
        /// <summary>Server key (<c>rl_srv_…</c>) for local evaluation, or client key (<c>rl_cli_…</c>) for apps.</summary>
        public string SdkKey { get; set; } = "";

        /// <summary>The API URL. Default <c>https://api.rolloutlab.dev</c>.</summary>
        public string BaseUrl { get; set; } = "https://api.rolloutlab.dev";

        /// <summary>Defaults to <see cref="EvaluationMode.Local"/> for <c>rl_srv_</c> keys and
        /// <see cref="EvaluationMode.Remote"/> otherwise.</summary>
        public EvaluationMode? Mode { get; set; }

        /// <summary>The default context. Server apps usually pass a context on each call instead.</summary>
        public EvalContext? Context { get; set; }

        /// <summary>How often to refresh flags. <see cref="TimeSpan.Zero"/> turns polling off. Default 30 seconds.</summary>
        public TimeSpan PollInterval { get; set; } = TimeSpan.FromSeconds(30);

        /// <summary>How often to send exposure and track events. <see cref="TimeSpan.Zero"/> turns the timer off
        /// (call <see cref="RolloutLabClient.FlushAsync"/> yourself). Default 5 seconds.</summary>
        public TimeSpan FlushInterval { get; set; } = TimeSpan.FromSeconds(5);

        /// <summary>How long one HTTP request may take. Default 10 seconds.</summary>
        public TimeSpan RequestTimeout { get; set; } = TimeSpan.FromSeconds(10);

        /// <summary>Values served before the first fetch completes, and for flags that error. Values must
        /// serialize to JSON.</summary>
        public IDictionary<string, object?>? Bootstrap { get; set; }

        /// <summary>Send an exposure for every evaluation, not only rollouts and experiments. Default false.</summary>
        public bool ExposeAll { get; set; }

        /// <summary>How <see cref="RolloutLabClient.Json{T}"/> deserializes JSON flags. Default: the ASP.NET Core web
        /// defaults, so <c>{"maxItems": 5}</c> fills a <c>MaxItems</c> property.</summary>
        public JsonSerializerOptions? JsonSerializerOptions { get; set; }

        /// <summary>Called with network and parsing errors from background work. Flag reads never throw.</summary>
        public Action<Exception>? OnError { get; set; }
    }
}
