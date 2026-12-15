<?php

declare(strict_types=1);

namespace RolloutLab\Http;

/**
 * Sends the SDK's HTTP requests. The default, {@see NativeTransport}, uses curl or PHP streams. Use
 * {@see Psr18Transport} to go through your framework's PSR-18 client, or {@see CallbackTransport} in tests.
 */
interface Transport
{
    /**
     * @param array<string, string> $headers
     * @throws \Throwable on network errors
     */
    public function send(string $method, string $url, array $headers, ?string $body, float $timeout): Response;
}
