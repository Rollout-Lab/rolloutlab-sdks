<?php

declare(strict_types=1);

namespace RolloutLab\Http;

/**
 * A transport backed by a function, for tests and offline demos:
 *
 * ```php
 * new CallbackTransport(fn (string $method, string $url) => str_ends_with($url, '/sdk/v1/flags')
 *     ? new Response(200, file_get_contents('flags.json'))
 *     : new Response(202));
 * ```
 */
final class CallbackTransport implements Transport
{
    /** @var \Closure(string, string, array<string, string>, ?string): Response */
    private \Closure $fn;

    /** @param callable(string $method, string $url, array<string, string> $headers, ?string $body): Response $fn */
    public function __construct(callable $fn)
    {
        $this->fn = \Closure::fromCallable($fn);
    }

    public function send(string $method, string $url, array $headers, ?string $body, float $timeout): Response
    {
        return ($this->fn)($method, $url, $headers, $body);
    }
}
