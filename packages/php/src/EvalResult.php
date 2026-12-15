<?php

declare(strict_types=1);

namespace RolloutLab;

/** A flag's value for one context, with the variation and the reason. Mirrors `EvalResult` in @rolloutlab/js. */
final class EvalResult implements \JsonSerializable
{
    /**
     * @param mixed       $value     The served value: bool, string, int|float, null, or an array for JSON flags.
     * @param string|null $variation The served variation's key, or null when the fallback was returned.
     * @param int|null    $version   The flag config version this result came from, when known.
     */
    public function __construct(
        public readonly string $flagKey,
        public readonly mixed $value,
        public readonly ?string $variation,
        public readonly EvalReason $reason,
        public readonly ?int $version = null,
    ) {
    }

    /** @param array<string, mixed> $data */
    public static function fromArray(string $flagKey, array $data): self
    {
        return new self(
            $flagKey,
            $data['value'] ?? null,
            is_string($data['variation'] ?? null) ? $data['variation'] : null,
            EvalReason::fromArray(is_array($data['reason'] ?? null) ? $data['reason'] : []),
            is_int($data['version'] ?? null) ? $data['version'] : null,
        );
    }

    public function toArray(): array
    {
        $out = ['flagKey' => $this->flagKey, 'value' => $this->value, 'variation' => $this->variation, 'reason' => $this->reason->toArray()];
        if ($this->version !== null) {
            $out['version'] = $this->version;
        }
        return $out;
    }

    public function jsonSerialize(): array
    {
        return $this->toArray();
    }
}
