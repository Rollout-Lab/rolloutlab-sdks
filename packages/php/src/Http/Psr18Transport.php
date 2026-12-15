<?php

declare(strict_types=1);

namespace RolloutLab\Http;

use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestFactoryInterface;
use Psr\Http\Message\StreamFactoryInterface;

/**
 * Sends requests through a PSR-18 HTTP client, such as Guzzle or Symfony HttpClient's Psr18Client. The client's own
 * timeout settings apply.
 */
final class Psr18Transport implements Transport
{
    public function __construct(
        private readonly ClientInterface $client,
        private readonly RequestFactoryInterface $requests,
        private readonly StreamFactoryInterface $streams,
    ) {
    }

    public function send(string $method, string $url, array $headers, ?string $body, float $timeout): Response
    {
        $req = $this->requests->createRequest($method, $url);
        foreach ($headers as $k => $v) {
            $req = $req->withHeader($k, $v);
        }
        if ($body !== null) {
            $req = $req->withBody($this->streams->createStream($body));
        }
        $res = $this->client->sendRequest($req);
        $out = [];
        foreach ($res->getHeaders() as $k => $_) {
            $out[strtolower((string) $k)] = $res->getHeaderLine((string) $k);
        }
        return new Response($res->getStatusCode(), (string) $res->getBody(), $out);
    }
}
