<?php

declare(strict_types=1);

namespace RolloutLab\Symfony;

use RolloutLab\Client;

/** Sends queued events after the response is sent (kernel.terminate) or a command ends. */
final class TerminateListener
{
    public function __construct(private readonly Client $client, private readonly ?ErrorLogger $errors = null)
    {
    }

    public function __invoke(): void
    {
        try {
            $this->client->flush();
        } catch (\Throwable $e) {
            // events stay queued in memory; long-running workers retry on the next terminate
            $this->errors?->log($e);
        }
    }
}
