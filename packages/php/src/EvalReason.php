<?php

declare(strict_types=1);

namespace RolloutLab;

/** Why a flag served the value it did. Mirrors `EvalReason` in @rolloutlab/js. */
final class EvalReason implements \JsonSerializable
{
    public const OFF = 'OFF';
    public const TARGET_MATCH = 'TARGET_MATCH';
    public const RULE_MATCH = 'RULE_MATCH';
    public const FALLTHROUGH = 'FALLTHROUGH';
    public const ERROR = 'ERROR';

    public const FLAG_NOT_FOUND = 'FLAG_NOT_FOUND';
    public const MALFORMED_FLAG = 'MALFORMED_FLAG';
    public const WRONG_TYPE = 'WRONG_TYPE';

    /**
     * @param string      $kind      OFF, TARGET_MATCH, RULE_MATCH, FALLTHROUGH or ERROR.
     * @param string|null $ruleId    The matching rule's id, for RULE_MATCH.
     * @param bool|null   $inRollout True when the value came from a percentage rollout (eligible for experiments).
     * @param string|null $errorKind FLAG_NOT_FOUND, MALFORMED_FLAG or WRONG_TYPE, for ERROR.
     */
    public function __construct(
        public readonly string $kind,
        public readonly ?string $ruleId = null,
        public readonly ?bool $inRollout = null,
        public readonly ?string $errorKind = null,
    ) {
    }

    public static function error(string $errorKind): self
    {
        return new self(self::ERROR, errorKind: $errorKind);
    }

    /** @param array<string, mixed> $data */
    public static function fromArray(array $data): self
    {
        return new self(
            is_string($data['kind'] ?? null) ? $data['kind'] : self::ERROR,
            is_string($data['ruleId'] ?? null) ? $data['ruleId'] : null,
            is_bool($data['inRollout'] ?? null) ? $data['inRollout'] : null,
            is_string($data['errorKind'] ?? null) ? $data['errorKind'] : null,
        );
    }

    /** @return array<string, string|bool> The wire format, without unset fields. */
    public function toArray(): array
    {
        $out = ['kind' => $this->kind];
        if ($this->ruleId !== null) {
            $out['ruleId'] = $this->ruleId;
        }
        if ($this->inRollout !== null) {
            $out['inRollout'] = $this->inRollout;
        }
        if ($this->errorKind !== null) {
            $out['errorKind'] = $this->errorKind;
        }
        return $out;
    }

    public function jsonSerialize(): array
    {
        return $this->toArray();
    }

    /** "RULE_MATCH paid-plans rollout", "OFF"… */
    public function __toString(): string
    {
        return implode(' ', array_filter([$this->kind, $this->ruleId ?? '', $this->inRollout ? 'rollout' : ''], static fn ($s) => $s !== ''));
    }
}
