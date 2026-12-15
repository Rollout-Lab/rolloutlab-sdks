<?php

declare(strict_types=1);

namespace RolloutLab;

/** Network and API errors from refresh() and flush(). Flag reads never throw. */
class RolloutLabException extends \RuntimeException
{
}
