<?php

declare(strict_types=1);

namespace RolloutLab\Http;

/** An HTTP response, as the SDK needs it. */
final class Response
{
    /** @var array<string, string> Header names in lower case. */
    public readonly array $headers;

    /** @param array<string, string> $headers */
    public function __construct(
        public readonly int $status,
        string $body = '',
        array $headers = [],
    ) {
        $this->body = $body;
        $this->headers = array_change_key_case($headers, CASE_LOWER);
    }

    public readonly string $body;

    public function header(string $name): ?string
    {
        return $this->headers[strtolower($name)] ?? null;
    }

    public function ok(): bool
    {
        return $this->status >= 200 && $this->status <= 299;
    }
}
