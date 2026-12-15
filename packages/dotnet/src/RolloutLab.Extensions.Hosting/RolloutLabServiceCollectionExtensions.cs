using System;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;

namespace RolloutLab
{
    /// <summary>Settings for <see cref="RolloutLabServiceCollectionExtensions.AddRolloutLab(IServiceCollection, Action{RolloutLabHostingOptions})"/>.</summary>
    public sealed class RolloutLabHostingOptions
    {
        /// <summary>The client settings. <see cref="RolloutLabOptions.SdkKey"/> is required.</summary>
        public RolloutLabOptions Client { get; } = new RolloutLabOptions();

        /// <summary>Shortcut for <c>Client.SdkKey</c>.</summary>
        public string SdkKey
        {
            get => Client.SdkKey;
            set => Client.SdkKey = value;
        }

        /// <summary>How long app startup waits for the first flag fetch. Requests that arrive before flags load get
        /// fallback values. <see cref="TimeSpan.Zero"/> doesn't wait. Default 5 seconds.</summary>
        public TimeSpan StartupTimeout { get; set; } = TimeSpan.FromSeconds(5);
    }

    /// <summary>Registers Rollout Lab with Microsoft.Extensions.DependencyInjection.</summary>
    public static class RolloutLabServiceCollectionExtensions
    {
        /// <summary>The name of the <see cref="HttpClient"/> the SDK gets from <see cref="IHttpClientFactory"/>.
        /// Configure it with <c>services.AddHttpClient(RolloutLabServiceCollectionExtensions.HttpClientName)</c>.</summary>
        public const string HttpClientName = "RolloutLab";

        /// <summary>
        /// Registers one <see cref="RolloutLabClient"/> (also as <see cref="IRolloutLabClient"/>) for the app. Startup
        /// waits up to <see cref="RolloutLabHostingOptions.StartupTimeout"/> for flags, and shutdown sends queued events.
        /// </summary>
        /// <example>
        /// <code>
        /// builder.Services.AddRolloutLab(o => o.SdkKey = builder.Configuration["RolloutLab:ServerKey"]!);
        /// </code>
        /// </example>
        public static IServiceCollection AddRolloutLab(this IServiceCollection services, Action<RolloutLabHostingOptions> configure)
        {
            if (services is null) throw new ArgumentNullException(nameof(services));
            if (configure is null) throw new ArgumentNullException(nameof(configure));
            var options = new RolloutLabHostingOptions();
            configure(options);
            if (string.IsNullOrWhiteSpace(options.SdkKey)) throw new ArgumentException("AddRolloutLab: SdkKey is required.", nameof(configure));

            services.AddHttpClient(HttpClientName);
            services.TryAddSingleton(options);
            services.TryAddSingleton(sp => new RolloutLabClient(options.Client, sp.GetRequiredService<IHttpClientFactory>().CreateClient(HttpClientName)));
            services.TryAddSingleton<IRolloutLabClient>(sp => sp.GetRequiredService<RolloutLabClient>());
            services.AddHostedService<RolloutLabHostedService>();
            return services;
        }

        /// <summary>Registers Rollout Lab with just an SDK key. See <see cref="AddRolloutLab(IServiceCollection, Action{RolloutLabHostingOptions})"/>.</summary>
        public static IServiceCollection AddRolloutLab(this IServiceCollection services, string sdkKey) =>
            services.AddRolloutLab(o => o.SdkKey = sdkKey);
    }

    /// <summary>Starts the client with the app (waiting briefly for flags) and closes it on shutdown so queued
    /// events are sent. Polling and event flushing run inside the client.</summary>
    public sealed class RolloutLabHostedService : IHostedService
    {
        private readonly RolloutLabClient _client;
        private readonly RolloutLabHostingOptions _options;

        /// <summary>Created by dependency injection.</summary>
        public RolloutLabHostedService(RolloutLabClient client, RolloutLabHostingOptions options)
        {
            _client = client;
            _options = options;
        }

        /// <inheritdoc />
        public async Task StartAsync(CancellationToken cancellationToken)
        {
            if (_options.StartupTimeout <= TimeSpan.Zero) return;
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(_options.StartupTimeout);
            try
            {
                await _client.ReadyAsync(cts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                // Timed out: start anyway and serve fallbacks until flags arrive.
            }
        }

        /// <inheritdoc />
        public Task StopAsync(CancellationToken cancellationToken) => _client.CloseAsync();
    }
}
