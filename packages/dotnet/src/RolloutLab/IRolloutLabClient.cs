using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RolloutLab
{
    /// <summary>
    /// What <see cref="RolloutLabClient"/> does, as an interface so you can inject it and swap in a fake in tests.
    /// </summary>
    public interface IRolloutLabClient : IAsyncDisposable, IDisposable
    {
        /// <summary>Local (server key) or remote (client key) evaluation.</summary>
        EvaluationMode Mode { get; }

        /// <summary>The current default context.</summary>
        EvalContext? Context { get; }

        /// <summary>True once flags have been fetched successfully at least once.</summary>
        bool Initialized { get; }

        /// <summary>Raised after a fetch with the keys of the flags that changed.</summary>
        event EventHandler<FlagsChangedEventArgs>? FlagsChanged;

        /// <summary>Calls <paramref name="listener"/> with the keys of the flags that change. Dispose the result to stop.</summary>
        IDisposable OnChange(Action<IReadOnlyList<string>> listener);

        /// <summary>Completes after the first fetch, whether it succeeded or failed.</summary>
        Task ReadyAsync(CancellationToken cancellationToken = default);

        /// <summary>Waits up to <paramref name="timeout"/> for the first fetch. Returns true if flags loaded in time.</summary>
        Task<bool> ReadyAsync(TimeSpan timeout);

        /// <summary>Re-fetches flags now.</summary>
        Task RefreshAsync();

        /// <summary>Switches the default context. In remote mode this re-fetches.</summary>
        Task IdentifyAsync(EvalContext context);

        /// <summary>The full result with the variation and reason.</summary>
        EvalDetail<T> Detail<T>(string key, T fallback, EvalContext? context = null);

        /// <summary>The flag's value, or <paramref name="fallback"/>.</summary>
        T Variation<T>(string key, T fallback, EvalContext? context = null);

        /// <summary>True only if the flag exists and serves <c>true</c>.</summary>
        bool IsEnabled(string key, EvalContext? context = null);

        /// <summary>A boolean flag's value.</summary>
        bool Bool(string key, bool fallback = false, EvalContext? context = null);

        /// <summary>A string flag's value.</summary>
        string String(string key, string fallback, EvalContext? context = null);

        /// <summary>A number flag's value.</summary>
        double Number(string key, double fallback, EvalContext? context = null);

        /// <summary>A JSON flag's value, deserialized into <typeparamref name="T"/>.</summary>
        T Json<T>(string key, T fallback, EvalContext? context = null);

        /// <summary>Every flag's value as JSON.</summary>
        IReadOnlyDictionary<string, JsonElement> All(EvalContext? context = null);

        /// <summary>Records a conversion or metric event for experiments.</summary>
        void Track(string metric, double? value = null, EvalContext? context = null);

        /// <summary>Sends queued events now.</summary>
        Task FlushAsync();

        /// <summary>Stops polling, sends queued events and releases resources.</summary>
        Task CloseAsync();
    }
}
