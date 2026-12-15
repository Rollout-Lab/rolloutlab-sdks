<?php

declare(strict_types=1);

namespace RolloutLab\Laravel\Facades;

use Illuminate\Support\Facades\Facade;
use RolloutLab\Client;

/**
 * @method static bool isEnabled(string $key, ?array $context = null)
 * @method static bool bool(string $key, bool $fallback = false, ?array $context = null)
 * @method static string string(string $key, string $fallback, ?array $context = null)
 * @method static int|float number(string $key, int|float $fallback, ?array $context = null)
 * @method static array json(string $key, array $fallback, ?array $context = null)
 * @method static mixed variation(string $key, mixed $fallback, ?array $context = null)
 * @method static \RolloutLab\EvalResult detail(string $key, mixed $fallback, ?array $context = null)
 * @method static array all(?array $context = null)
 * @method static void track(string $metric, int|float|null $value = null, ?array $context = null)
 * @method static void identify(array $context)
 * @method static void refresh()
 * @method static void flush()
 *
 * @see Client
 */
final class RolloutLab extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return Client::class;
    }
}
