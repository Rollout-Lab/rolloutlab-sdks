# Rollout Lab for .NET

Feature flags and experiments for .NET from [Rollout Lab](https://rolloutlab.dev). One package for ASP.NET Core,
worker services, console apps, MAUI, WPF and Unity (`netstandard2.0` and `net8.0`, with `System.Text.Json` as its only
dependency).

```sh
dotnet add package RolloutLab
dotnet add package RolloutLab.Extensions.Hosting   # optional: services.AddRolloutLab() for ASP.NET Core
```

## Quick start

```csharp
using RolloutLab;

await using var flags = new RolloutLabClient(Environment.GetEnvironmentVariable("ROLLOUTLAB_SERVER_KEY")!);
await flags.ReadyAsync(); // after the first fetch, success or failure

var user = new EvalContext("user-42") { ["plan"] = "pro", ["country"] = "DE" };

if (flags.IsEnabled("checkout.one-page", user)) { /* new path */ }
var layout = flags.String("checkout.layout", "classic", user);
var limit = flags.Number("search.max-results", 20, user);
var detail = flags.Detail("checkout.layout", "classic", user);  // value, variation and reason
flags.Track("checkout.completed", 49, user);                      // for experiments
```

Flag reads never throw. If a flag is missing, not loaded yet or the wrong type, you get the fallback, and
`Detail()` tells you why.

## ASP.NET Core

```csharp
builder.Services.AddRolloutLab(o => o.SdkKey = builder.Configuration["RolloutLab:ServerKey"]!);

app.MapGet("/checkout", (IRolloutLabClient flags, HttpContext http) =>
{
    var user = new EvalContext(http.User.FindFirst("sub")?.Value ?? "anonymous");
    return flags.IsEnabled("checkout.one-page", user) ? Results.Ok("one-page") : Results.Ok("classic");
});
```

`AddRolloutLab` registers one client for the app (as `RolloutLabClient` and `IRolloutLabClient`), uses
`IHttpClientFactory`, waits up to five seconds at startup for flags and sends queued events on shutdown.

## Server keys and client keys

| | Server key `rl_srv_…` | Client key `rl_cli_…` |
|---|---|---|
| Use in | ASP.NET Core, workers, functions | MAUI, WPF, Unity and other apps users can inspect |
| Mode | Local: downloads the ruleset and evaluates in-process | Remote: the API evaluates for the current context |
| Keep secret? | Yes | No |

In remote mode, set `Context` in the options and call `IdentifyAsync` after sign-in.

Docs: [rolloutlab.dev/docs/dotnet](https://rolloutlab.dev/docs/dotnet/). License: MIT.
