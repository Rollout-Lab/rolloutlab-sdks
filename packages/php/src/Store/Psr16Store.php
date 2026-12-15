<?php

declare(strict_types=1);

namespace RolloutLab\Store;

/**
 * Adapts any PSR-16 cache (psr/simple-cache 1, 2 or 3): Laravel's `Cache::store('redis')`, Symfony's `Psr16Cache`,
 * and so on.
 */
final class Psr16Store implements Store
{
    /** @param object $cache A \Psr\SimpleCache\CacheInterface. */
    public function __construct(private readonly object $cache)
    {
        if (!interface_exists(\Psr\SimpleCache\CacheInterface::class) || !$cache instanceof \Psr\SimpleCache\CacheInterface) {
            throw new \InvalidArgumentException('rolloutlab: cache must be a PSR-16 CacheInterface or a RolloutLab\Store\Store');
        }
    }

    public function get(string $key): ?string
    {
        /** @var \Psr\SimpleCache\CacheInterface $c */
        $c = $this->cache;
        $v = $c->get($key);
        return is_string($v) ? $v : null;
    }

    public function set(string $key, string $value, int $ttl): void
    {
        /** @var \Psr\SimpleCache\CacheInterface $c */
        $c = $this->cache;
        $c->set($key, $value, $ttl);
    }
}
