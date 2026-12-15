<?php

declare(strict_types=1);

namespace RolloutLab\Store;

/** Keeps the ruleset only for the life of the process. For tests, CLI scripts and long-running workers. */
final class MemoryStore implements Store
{
    /** @var array<string, array{0: string, 1: float}> */
    private array $items = [];

    public function get(string $key): ?string
    {
        $item = $this->items[$key] ?? null;
        if ($item === null || $item[1] < microtime(true)) {
            return null;
        }
        return $item[0];
    }

    public function set(string $key, string $value, int $ttl): void
    {
        $this->items[$key] = [$value, microtime(true) + $ttl];
    }
}
