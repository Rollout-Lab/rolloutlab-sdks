<?php

declare(strict_types=1);

namespace RolloutLab\Store;

/**
 * Where the SDK keeps the downloaded ruleset between requests. PHP starts fresh on every request, so without a
 * shared store each request would download the flags again.
 *
 * The client's `cache` option takes one of these or any PSR-16 cache (Laravel's `Cache::store()`, Symfony's
 * `Psr16Cache`, an APCu or Redis cache), which it wraps in {@see Psr16Store}.
 */
interface Store
{
    /** The stored string, or null when there is none. */
    public function get(string $key): ?string;

    /** Store a string for up to $ttl seconds. */
    public function set(string $key, string $value, int $ttl): void;
}
