<?php

declare(strict_types=1);

namespace RolloutLab\Store;

/** Keeps the ruleset in APCu shared memory: the fastest option on a single PHP-FPM server. Needs ext-apcu. */
final class ApcuStore implements Store
{
    public function __construct()
    {
        if (!function_exists('apcu_fetch')) {
            throw new \LogicException('rolloutlab: ApcuStore needs the apcu extension');
        }
    }

    public function get(string $key): ?string
    {
        $v = apcu_fetch($key, $ok);
        return $ok && is_string($v) ? $v : null;
    }

    public function set(string $key, string $value, int $ttl): void
    {
        apcu_store($key, $value, $ttl);
    }
}
