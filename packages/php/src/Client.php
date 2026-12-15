<?php

declare(strict_types=1);

namespace RolloutLab;

use RolloutLab\Http\CallbackTransport;
use RolloutLab\Http\NativeTransport;
use RolloutLab\Http\Transport;
use RolloutLab\Internal\Js;
use RolloutLab\Store\FileStore;
use RolloutLab\Store\Psr16Store;
use RolloutLab\Store\Store;

/**
 * Feature flag client for PHP. Mirrors `RolloutlabClient` in @rolloutlab/js.
 *
 * PHP starts fresh on every request, so there's no background polling. Instead the client keeps the ruleset in a
 * shared cache (a file by default, or any PSR-16 cache) and downloads it again, with `If-None-Match`, once the cached
 * copy is older than `pollInterval`. Most requests read flags straight from the cache with no network call.
 *
 * Events (exposures, serve counts and `track()` conversions) are buffered and sent once, when the request ends.
 *
 * Flag reads never throw: on any problem they return the fallback, and {@see Client::detail()} tells you why.
 */
class Client
{
    public const VERSION = '0.1.0';

    public readonly string $sdkKey;
    public readonly string $baseUrl;
    public readonly Mode $mode;
    public readonly float $pollInterval;

    private readonly Transport $transport;
    private readonly ?Store $store;
    private readonly string $cacheKey;
    /** @var (\Closure(\Throwable): void)|null */
    private readonly ?\Closure $onError;
    /** @var \Closure(): float */
    private readonly \Closure $now;

    /** @var array<string, mixed>|null */
    private ?array $context;
    /** @var array<string, array<string, mixed>> */
    private array $ruleset = [];
    /** @var array<string, EvalResult> */
    private array $remote = [];
    private ?string $etag = null;
    /** When the ruleset in memory was last confirmed fresh, or null before the first load. */
    private ?float $checkedAt = null;
    /** @var list<array<string, mixed>> */
    private array $queue = [];
    /** @var array<string, true> */
    private array $seen = [];
    /** @var array<string, int> "flag\0variation" => serves since the last flush */
    private array $served = [];
    /** @var list<\Closure(list<string>): void> */
    private array $listeners = [];
    private bool $shutdownRegistered = false;
    private bool $closed = false;

    /**
     * @param string                    $sdkKey          Server key (`rl_srv_…`) for local evaluation, or client key (`rl_cli_…`).
     * @param string                    $baseUrl         API base URL.
     * @param Mode|null                 $mode            Defaults to Local for `rl_srv_` keys and Remote otherwise.
     * @param array<string, mixed>|null $context         Default context. Server apps usually pass one per call instead.
     * @param int|float                 $pollInterval    Seconds a downloaded ruleset stays fresh before the next request re-checks it. 0 downloads once per process and skips the shared cache.
     * @param object|false|null         $cache           Where to share the ruleset between requests: a PSR-16 cache or a {@see Store}. Null uses a {@see FileStore} in the temp folder; false keeps it in this process only.
     * @param array<string, mixed>      $bootstrap       Values to serve when a flag can't be evaluated (not downloaded yet, API down).
     * @param bool                      $exposeAll       Send an exposure for every evaluation, not just rollouts and experiments.
     * @param Transport|callable|null   $transport       How to send HTTP requests. Defaults to curl or PHP streams. A callable gets ($method, $url, $headers, $body) and returns a {@see Http\Response}.
     * @param callable|null             $onError         Called with network, parsing and cache errors.
     * @param float                     $timeout         Seconds before an HTTP request gives up.
     * @param bool                      $flushOnShutdown Send queued events when the request ends.
     * @param bool                      $finishRequest   On PHP-FPM, end the response (fastcgi_finish_request) before sending events at shutdown, so visitors don't wait for them.
     * @param callable|null             $clock           Returns the current Unix time in seconds. For tests.
     */
    public function __construct(
        string $sdkKey,
        string $baseUrl = 'https://api.rolloutlab.dev',
        ?Mode $mode = null,
        ?array $context = null,
        int|float $pollInterval = 30,
        object|false|null $cache = null,
        private readonly array $bootstrap = [],
        private readonly bool $exposeAll = false,
        Transport|callable|null $transport = null,
        ?callable $onError = null,
        private readonly float $timeout = 3.0,
        private readonly bool $flushOnShutdown = true,
        private readonly bool $finishRequest = true,
        ?callable $clock = null,
    ) {
        $this->sdkKey = $sdkKey;
        $this->baseUrl = rtrim($baseUrl, '/');
        $this->mode = $mode ?? (str_starts_with($sdkKey, 'rl_srv_') ? Mode::Local : Mode::Remote);
        $this->context = $context;
        $this->pollInterval = max(0.0, (float) $pollInterval);
        $this->transport = match (true) {
            $transport instanceof Transport => $transport,
            $transport !== null => new CallbackTransport($transport),
            default => new NativeTransport(),
        };
        $this->store = match (true) {
            $cache === false || $this->pollInterval <= 0 || $this->mode === Mode::Remote => null,
            $cache === null => new FileStore(),
            $cache instanceof Store => $cache,
            default => new Psr16Store($cache),
        };
        $this->cacheKey = 'rolloutlab.ruleset.' . substr(hash('sha256', $this->baseUrl . "\n" . $sdkKey), 0, 32);
        $this->onError = $onError === null ? null : \Closure::fromCallable($onError);
        $this->now = $clock === null ? static fn (): float => microtime(true) : \Closure::fromCallable($clock);
    }

    /**
     * Load flags now: from the shared cache when it's fresh, otherwise from the API. Reads do this on their own the
     * first time, so calling it is optional. Never throws (errors go to onError).
     */
    public function ready(): void
    {
        $this->ensureFresh();
    }

    /** True once flags have been loaded from the API or the cache. */
    public function isReady(): bool
    {
        return $this->checkedAt !== null && ($this->ruleset !== [] || $this->remote !== [] || $this->etag !== null);
    }

    /**
     * Download flags now, skipping the cache's freshness check. Calls change listeners with the keys whose
     * config changed. Throws {@see RolloutLabException} on network and API errors.
     */
    public function refresh(): void
    {
        if ($this->closed) {
            return;
        }
        if ($this->mode === Mode::Local) {
            $this->fetchRuleset($this->readCache());
        } else {
            $this->fetchRemote();
        }
    }

    /** The default context set with `context` or identify(). */
    public function getContext(): ?array
    {
        return $this->context;
    }

    /**
     * Switch the default context (for example after sign-in). In remote mode this fetches values for it.
     *
     * @param array<string, mixed> $context
     */
    public function identify(array $context): void
    {
        $this->context = $context;
        if ($this->mode === Mode::Remote) {
            $this->guard(fn () => $this->fetchRemote());
        }
    }

    /**
     * Full evaluation result with the variation and reason. Useful for debugging and for agents.
     *
     * @param array<string, mixed>|null $context
     */
    public function detail(string $key, mixed $fallback, ?array $context = null): EvalResult
    {
        $ctx = $context ?? $this->context;
        try {
            if ($this->mode === Mode::Local) {
                if ($ctx === null) {
                    return new EvalResult($key, $fallback, null, EvalReason::error(EvalReason::MALFORMED_FLAG));
                }
                $this->ensureFresh();
                $r = Evaluator::evaluate($this->ruleset[$key] ?? null, $ctx, $fallback);
            } else {
                $this->ensureFresh();
                $r = $this->remote[$key] ?? new EvalResult($key, $fallback, null, EvalReason::error(EvalReason::FLAG_NOT_FOUND));
            }
            if ($r->reason->kind === EvalReason::ERROR && array_key_exists($key, $this->bootstrap)) {
                $r = new EvalResult($r->flagKey, $this->bootstrap[$key], $r->variation, $r->reason, $r->version);
            }
            if ($r->reason->kind !== EvalReason::ERROR && $fallback !== null && Js::typeOf($fallback) !== Js::typeOf($r->value)) {
                $r = new EvalResult($r->flagKey, $fallback, $r->variation, EvalReason::error(EvalReason::WRONG_TYPE), $r->version);
            }
            if ($ctx !== null && $r->variation !== null) {
                $this->recordExposure($key, $r, Js::string(Js::get($ctx, 'key')));
            }
            return new EvalResult($key, $r->value, $r->variation, $r->reason, $r->version);
        } catch (\Throwable $e) {
            $this->report($e);
            return new EvalResult($key, $fallback, null, EvalReason::error(EvalReason::MALFORMED_FLAG));
        }
    }

    /** The flag's value, or the fallback. */
    public function variation(string $key, mixed $fallback, ?array $context = null): mixed
    {
        return $this->detail($key, $fallback, $context)->value;
    }

    public function bool(string $key, bool $fallback = false, ?array $context = null): bool
    {
        return (bool) $this->variation($key, $fallback, $context);
    }

    /** Whether an on/off flag is on. False when it's off, missing or can't be evaluated. */
    public function isEnabled(string $key, ?array $context = null): bool
    {
        return $this->bool($key, false, $context);
    }

    public function string(string $key, string $fallback, ?array $context = null): string
    {
        return (string) $this->variation($key, $fallback, $context);
    }

    public function number(string $key, int|float $fallback, ?array $context = null): int|float
    {
        $v = $this->variation($key, $fallback, $context);
        return is_int($v) || is_float($v) ? $v : $fallback;
    }

    /**
     * A JSON flag's value, decoded to arrays.
     *
     * @param array<mixed> $fallback
     * @return array<mixed>
     */
    public function json(string $key, array $fallback, ?array $context = null): array
    {
        $v = $this->variation($key, $fallback, $context);
        return is_array($v) ? $v : $fallback;
    }

    /**
     * Every flag's value for a context (local mode) or the current context (remote mode).
     *
     * @return array<string, mixed>
     */
    public function all(?array $context = null): array
    {
        $ctx = $context ?? $this->context;
        $this->ensureFresh();
        if ($this->mode === Mode::Remote) {
            return array_map(static fn (EvalResult $r) => $r->value, $this->remote);
        }
        if ($ctx === null) {
            return [];
        }
        $out = [];
        foreach ($this->ruleset as $k => $f) {
            $out[$k] = Evaluator::evaluate($f, $ctx)->value;
        }
        return $out;
    }

    /** Record a conversion or metric event for experiments. Sent when the request ends, or on flush(). */
    public function track(string $metric, int|float|null $value = null, ?array $context = null): void
    {
        $ctx = $context ?? $this->context;
        if ($ctx === null) {
            return;
        }
        $e = ['type' => 'track', 'metric' => $metric, 'contextKey' => Js::string(Js::get($ctx, 'key')), 'ts' => $this->nowMs()];
        if ($value !== null) {
            $e['value'] = $value;
        }
        $this->enqueue($e);
    }

    /**
     * Call $listener with the keys whose config changed after each download. Returns a function that removes it.
     *
     * @param callable(list<string>): void $listener
     */
    public function on(string $event, callable $listener): \Closure
    {
        $l = \Closure::fromCallable($listener);
        $this->listeners[] = $l;
        return function () use ($l): void {
            $this->listeners = array_values(array_filter($this->listeners, static fn ($x) => $x !== $l));
        };
    }

    /** Send queued events now. Throws {@see RolloutLabException} if the API can't be reached. */
    public function flush(): void
    {
        if ($this->served !== []) {
            $ctx = $this->context !== null ? Js::string(Js::get($this->context, 'key')) : 'sdk';
            foreach ($this->served as $k => $n) {
                [$flagKey, $variation] = explode("\0", (string) $k, 2);
                $this->queue[] = ['type' => 'summary', 'flagKey' => $flagKey, 'variation' => $variation, 'value' => $n, 'contextKey' => $ctx, 'ts' => $this->nowMs()];
            }
            $this->served = [];
        }
        while ($this->queue !== []) {
            $batch = array_splice($this->queue, 0, 1000);
            try {
                $res = $this->send('POST', '/sdk/v1/events', json_encode(['events' => $batch], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
                if (!$res->ok()) {
                    throw new RolloutLabException("rolloutlab: POST /sdk/v1/events failed ({$res->status})");
                }
            } catch (\Throwable $e) {
                // put events back (bounded) and surface the error
                $this->queue = array_merge(array_slice($batch, 0, max(0, 5000 - count($this->queue))), $this->queue);
                throw $e instanceof RolloutLabException ? $e : new RolloutLabException($e->getMessage(), 0, $e);
            }
        }
    }

    /** Send queued events and stop. Never throws. */
    public function close(): void
    {
        if ($this->closed) {
            return;
        }
        $this->closed = true;
        $this->guard(fn () => $this->flush());
    }

    /** @internal Runs at shutdown when events are queued. */
    public function onShutdown(): void
    {
        if ($this->closed || ($this->queue === [] && $this->served === [])) {
            return;
        }
        if ($this->finishRequest && PHP_SAPI === 'fpm-fcgi' && function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        }
        $this->close();
    }

    // ---------------------------------------------------------------------------------------------- internals

    private function ensureFresh(): void
    {
        if ($this->closed && $this->checkedAt !== null) {
            return;
        }
        if ($this->mode === Mode::Remote) {
            if ($this->checkedAt === null && $this->context !== null) {
                $this->checkedAt = ($this->now)();
                $this->guard(fn () => $this->fetchRemote());
            }
            return;
        }
        $now = ($this->now)();
        if ($this->checkedAt !== null && ($this->pollInterval <= 0 || $now - $this->checkedAt < $this->pollInterval)) {
            return;
        }
        $cached = $this->readCache();
        if ($cached !== null && $now - $cached['checkedAt'] < $this->pollInterval) {
            $this->etag = $cached['etag'];
            $this->checkedAt = $cached['checkedAt'];
            if ($cached['flags'] !== null) {
                $this->applyRuleset($cached['flags']);
            }
            return;
        }
        try {
            $this->fetchRuleset($cached);
        } catch (\Throwable $e) {
            $this->report($e);
            // Serve what we have, and don't let every request wait on a failing API: retry in a few seconds.
            $retry = min($this->pollInterval, 10.0);
            $this->checkedAt = $now - $this->pollInterval + $retry;
            if ($cached !== null && $cached['flags'] !== null && $this->ruleset === []) {
                $this->applyRuleset($cached['flags']);
            }
            $flags = $this->ruleset !== [] ? array_values($this->ruleset) : ($cached['flags'] ?? null);
            $this->writeCache($flags, $cached['etag'] ?? $this->etag, $this->checkedAt);
        }
    }

    /**
     * @param array{flags: list<array<string, mixed>>|null, etag: ?string, checkedAt: float}|null $cached
     */
    private function fetchRuleset(?array $cached): void
    {
        $etag = $this->etag ?? $cached['etag'] ?? null;
        $haveFlags = $this->ruleset !== [] || ($cached['flags'] ?? null) !== null;
        $res = $this->send('GET', '/sdk/v1/flags', null, $etag !== null && $haveFlags ? ['if-none-match' => $etag] : []);
        $now = ($this->now)();
        if ($res->status === 304) {
            if ($this->ruleset === [] && $cached !== null && $cached['flags'] !== null) {
                $this->applyRuleset($cached['flags']);
            }
            $this->etag = $etag;
            $this->checkedAt = $now;
            $this->writeCache(array_values($this->ruleset), $etag, $now);
            return;
        }
        if (!$res->ok()) {
            throw new RolloutLabException("rolloutlab: GET /sdk/v1/flags failed ({$res->status})");
        }
        $body = json_decode($res->body, true);
        if (!is_array($body) || !Js::isArray($body['flags'] ?? null)) {
            throw new RolloutLabException('rolloutlab: GET /sdk/v1/flags returned an unexpected body');
        }
        $flags = array_values(array_filter($body['flags'], static fn ($f) => is_array($f) && is_string($f['key'] ?? null)));
        $this->etag = $res->header('etag');
        $this->checkedAt = $now;
        $this->applyRuleset($flags);
        $this->writeCache($flags, $this->etag, $now);
    }

    private function fetchRemote(): void
    {
        if ($this->closed || $this->context === null) {
            return;
        }
        $res = $this->send('POST', '/sdk/v1/evaluate', json_encode(['context' => (object) $this->context], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
        if (!$res->ok()) {
            throw new RolloutLabException("rolloutlab: POST /sdk/v1/evaluate failed ({$res->status})");
        }
        $body = json_decode($res->body, true);
        $raw = is_array($body) && is_array($body['results'] ?? null) ? $body['results'] : [];
        $results = [];
        foreach ($raw as $k => $r) {
            if (is_array($r)) {
                $results[(string) $k] = EvalResult::fromArray((string) $k, $r);
            }
        }
        $changed = [];
        foreach ($results as $k => $r) {
            if (!isset($this->remote[$k]) || json_encode($this->remote[$k]->value) !== json_encode($r->value)) {
                $changed[] = $k;
            }
        }
        $this->remote = $results;
        $this->checkedAt = ($this->now)();
        $this->emit($changed);
    }

    /** @param list<array<string, mixed>> $flags */
    private function applyRuleset(array $flags): void
    {
        $next = [];
        $changed = [];
        foreach ($flags as $f) {
            $k = (string) $f['key'];
            $next[$k] = $f;
            $old = $this->ruleset[$k] ?? null;
            if ($old === null || ($old['config']['version'] ?? null) !== ($f['config']['version'] ?? null)) {
                $changed[] = $k;
            }
        }
        $this->ruleset = $next;
        $this->emit($changed);
    }

    /** @return array{flags: list<array<string, mixed>>|null, etag: ?string, checkedAt: float}|null */
    private function readCache(): ?array
    {
        if ($this->store === null) {
            return null;
        }
        try {
            $raw = $this->store->get($this->cacheKey);
            if ($raw === null) {
                return null;
            }
            $d = json_decode($raw, true);
            if (!is_array($d) || ($d['v'] ?? null) !== 1 || !is_numeric($d['checkedAt'] ?? null)) {
                return null;
            }
            return [
                'flags' => Js::isArray($d['flags'] ?? null) ? $d['flags'] : null,
                'etag' => is_string($d['etag'] ?? null) ? $d['etag'] : null,
                'checkedAt' => (float) $d['checkedAt'],
            ];
        } catch (\Throwable $e) {
            $this->report($e);
            return null;
        }
    }

    /** @param list<array<string, mixed>>|null $flags */
    private function writeCache(?array $flags, ?string $etag, float $checkedAt): void
    {
        if ($this->store === null) {
            return;
        }
        try {
            // Keep a stale copy for a day so an API outage serves the last flags instead of fallbacks.
            $ttl = (int) max(86400, $this->pollInterval * 10);
            $this->store->set($this->cacheKey, json_encode(['v' => 1, 'flags' => $flags, 'etag' => $etag, 'checkedAt' => $checkedAt], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION), $ttl);
        } catch (\Throwable $e) {
            $this->report($e);
        }
    }

    /** @param array<string, string> $extra */
    private function send(string $method, string $path, ?string $body, array $extra = []): Http\Response
    {
        $headers = [
            'x-rolloutlab-key' => $this->sdkKey,
            'content-type' => 'application/json',
            'accept' => 'application/json',
            'user-agent' => 'rolloutlab-php/' . self::VERSION,
        ] + $extra;
        return $this->transport->send($method, $this->baseUrl . $path, $headers, $body, $this->timeout);
    }

    private function recordExposure(string $flagKey, EvalResult $r, string $contextKey): void
    {
        $sk = $flagKey . "\0" . $r->variation;
        $this->served[$sk] = ($this->served[$sk] ?? 0) + 1;
        $this->registerShutdown();
        $id = $sk . "\0" . $contextKey;
        if (isset($this->seen[$id])) {
            return;
        }
        $this->seen[$id] = true;
        if (count($this->seen) > 50000) {
            $this->seen = [];
        }
        $exposure = $this->exposeAll || $r->reason->inRollout === true;
        $this->enqueue(['type' => $exposure ? 'exposure' : 'evaluation', 'flagKey' => $flagKey, 'variation' => $r->variation, 'contextKey' => $contextKey, 'ts' => $this->nowMs()]);
    }

    /** @param array<string, mixed> $event */
    private function enqueue(array $event): void
    {
        if (count($this->queue) >= 10000) {
            array_shift($this->queue);
        }
        $this->queue[] = $event;
        $this->registerShutdown();
    }

    private function registerShutdown(): void
    {
        if ($this->shutdownRegistered || !$this->flushOnShutdown) {
            return;
        }
        $this->shutdownRegistered = true;
        register_shutdown_function([$this, 'onShutdown']);
    }

    /** @param list<string> $keys */
    private function emit(array $keys): void
    {
        if ($keys === []) {
            return;
        }
        foreach ($this->listeners as $l) {
            try {
                $l($keys);
            } catch (\Throwable $e) {
                $this->report($e);
            }
        }
    }

    private function guard(callable $fn): void
    {
        try {
            $fn();
        } catch (\Throwable $e) {
            $this->report($e);
        }
    }

    private function report(\Throwable $e): void
    {
        if ($this->onError !== null) {
            try {
                ($this->onError)($e);
            } catch (\Throwable) {
            }
        }
    }

    private function nowMs(): int
    {
        return (int) round(($this->now)() * 1000);
    }
}
