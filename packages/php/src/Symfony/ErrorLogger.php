<?php

declare(strict_types=1);

namespace RolloutLab\Symfony;

/** Sends SDK errors to the app's PSR-3 logger, when there is one. */
final class ErrorLogger
{
    /** @param \Psr\Log\LoggerInterface|null $logger */
    public function __construct(private readonly ?object $logger = null)
    {
    }

    public function log(\Throwable $e): void
    {
        $this->logger?->warning('rolloutlab: ' . $e->getMessage(), ['exception' => $e]);
    }
}
