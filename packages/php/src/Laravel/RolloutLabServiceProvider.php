<?php

declare(strict_types=1);

namespace RolloutLab\Laravel;

use Illuminate\Support\Facades\Blade;
use Illuminate\Support\ServiceProvider;
use RolloutLab\Client;

/**
 * Registers a shared {@see Client} for Laravel (auto-discovered). Reads config/rolloutlab.php, shares the ruleset
 * through your cache store, logs SDK errors, and sends events after the response is sent.
 */
final class RolloutLabServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/../../config/rolloutlab.php', 'rolloutlab');

        $this->app->singleton(Client::class, function ($app): Client {
            $config = $app['config']->get('rolloutlab', []);
            $store = $config['cache_store'] ?? null;
            $cache = false;
            if ($store !== false && $store !== 'false' && $app->bound('cache')) {
                // Illuminate\Cache\Repository implements PSR-16.
                $cache = $app['cache']->store($store ?: null);
            }
            return new Client(
                sdkKey: (string) ($config['sdk_key'] ?? ''),
                baseUrl: (string) ($config['base_url'] ?? 'https://api.rolloutlab.dev'),
                pollInterval: (int) ($config['poll_interval'] ?? 30),
                cache: $cache,
                exposeAll: (bool) ($config['expose_all'] ?? false),
                onError: static function (\Throwable $e) use ($app): void {
                    if ($app->bound('log')) {
                        $app['log']->warning('rolloutlab: ' . $e->getMessage());
                    }
                },
                timeout: (float) ($config['timeout'] ?? 3.0),
            );
        });
        $this->app->alias(Client::class, 'rolloutlab');
    }

    public function boot(): void
    {
        if (method_exists($this->app, 'runningInConsole') && $this->app->runningInConsole()) {
            $this->publishes([__DIR__ . '/../../config/rolloutlab.php' => $this->app->configPath('rolloutlab.php')], 'rolloutlab-config');
        }

        // Send queued events once the response has gone out. Works on PHP-FPM and in Octane workers.
        if (method_exists($this->app, 'terminating')) {
            $this->app->terminating(function (): void {
                if ($this->app->resolved(Client::class)) {
                    try {
                        $this->app->make(Client::class)->flush();
                    } catch (\Throwable $e) {
                        if ($this->app->bound('log')) {
                            $this->app['log']->warning('rolloutlab: ' . $e->getMessage());
                        }
                    }
                }
            });
        }

        // @flag('new-checkout', ['key' => (string) auth()->id()]) … @else … @endflag
        if (class_exists(Blade::class) && $this->app->bound('blade.compiler')) {
            Blade::if('flag', fn (string $key, array $context): bool => $this->app->make(Client::class)->isEnabled($key, $context));
        }
    }
}
