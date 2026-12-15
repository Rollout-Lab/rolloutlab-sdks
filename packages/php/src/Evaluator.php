<?php

declare(strict_types=1);

namespace RolloutLab;

use RolloutLab\Internal\Js;

/**
 * Port of packages/core/src/evaluate.ts. Keep the two in step: the shared cases in tests/fixtures/sdk_cases.json
 * are generated from core and must keep passing.
 *
 * Flags are evaluated as decoded JSON (the `/sdk/v1/flags` payload, decoded with `json_decode($s, true)`) rather
 * than typed models, so malformed configs behave the way they do in core instead of failing to parse.
 */
final class Evaluator
{
    /**
     * Evaluate one flag for one context. Pure and synchronous. Never throws: a flag that can't be evaluated
     * returns the fallback with an ERROR / MALFORMED_FLAG reason.
     *
     * @param array<string, mixed>|null $flag    A flag snapshot from `/sdk/v1/flags`, or null when it doesn't exist.
     * @param array<string, mixed>      $context The context; `key` is what rollouts bucket on by default.
     */
    public static function evaluate(?array $flag, array $context, mixed $fallback = null): EvalResult
    {
        if ($flag === null) {
            return new EvalResult('', $fallback, null, EvalReason::error(EvalReason::FLAG_NOT_FOUND));
        }
        try {
            $cfg = $flag['config'] ?? null;
            if (!Js::isObject($cfg)) {
                throw new \UnexpectedValueException('missing config');
            }
            if (!Js::truthy(Js::get($cfg, 'enabled'))) {
                return self::result($flag, Js::get($cfg, 'offVariation'), new EvalReason(EvalReason::OFF), $fallback);
            }

            $targets = $cfg['targets'] ?? null;
            if ($targets !== null) {
                if (!is_array($targets)) {
                    throw new \UnexpectedValueException('targets must be an object');
                }
                $key = Js::get($context, 'key');
                foreach (self::entries($targets) as [$variation, $keys]) {
                    foreach (self::listOf($keys) as $k) {
                        if (Js::strictEquals($k, $key)) {
                            return self::result($flag, $variation, new EvalReason(EvalReason::TARGET_MATCH), $fallback);
                        }
                    }
                }
            }

            $rules = $cfg['rules'] ?? null;
            if ($rules !== null) {
                foreach (self::listOf($rules) as $rule) {
                    if (!is_array($rule)) {
                        throw new \UnexpectedValueException('rule must be an object');
                    }
                    $all = true;
                    foreach (self::listOf($rule['clauses'] ?? Js::undefined()) as $clause) {
                        if (!self::clauseMatches($clause, $context)) {
                            $all = false;
                            break;
                        }
                    }
                    if ($all) {
                        [$variation, $inRollout] = self::resolveServe($rule['serve'] ?? null, $flag, $context);
                        $id = Js::get($rule, 'id');
                        $ruleId = $id === null || Js::isUndefined($id) ? null : Js::string($id);
                        return self::result($flag, $variation, new EvalReason(EvalReason::RULE_MATCH, $ruleId, $inRollout), $fallback);
                    }
                }
            }

            [$variation, $inRollout] = self::resolveServe($cfg['fallthrough'] ?? null, $flag, $context);
            return self::result($flag, $variation, new EvalReason(EvalReason::FALLTHROUGH, inRollout: $inRollout), $fallback);
        } catch (\Throwable) {
            return new EvalResult(
                is_string($flag['key'] ?? null) ? $flag['key'] : '',
                $fallback,
                null,
                EvalReason::error(EvalReason::MALFORMED_FLAG),
            );
        }
    }

    /**
     * Evaluate every flag in a snapshot.
     *
     * @param iterable<array<string, mixed>> $flags
     * @param array<string, mixed>           $context
     * @return array<string, EvalResult>
     */
    public static function evaluateAll(iterable $flags, array $context): array
    {
        $out = [];
        foreach ($flags as $f) {
            $out[(string) ($f['key'] ?? '')] = self::evaluate($f, $context);
        }
        return $out;
    }

    /**
     * Whether one targeting clause matches a context.
     *
     * @param array<string, mixed> $context
     */
    public static function clauseMatches(mixed $clause, array $context): bool
    {
        if (!is_array($clause)) {
            throw new \UnexpectedValueException('clause must be an object');
        }
        $op = $clause['op'] ?? null;
        $actual = self::attr($context, Js::string(Js::get($clause, 'attribute')));
        if ($op === 'exists') {
            $result = self::matchOne('exists', $actual, null);
        } elseif (Js::isUndefined($actual)) {
            $result = $op === 'notIn';
        } elseif ($op === 'notIn') {
            $values = Js::isArray($actual) ? $actual : [$actual];
            $expected = self::listOf($clause['values'] ?? Js::undefined());
            $result = true;
            foreach ($values as $a) {
                foreach ($expected as $v) {
                    if (!self::matchOne('notIn', $a, $v)) {
                        $result = false;
                        break 2;
                    }
                }
            }
        } else {
            // arrays in context match if any element matches any value
            $values = Js::isArray($actual) ? $actual : [$actual];
            $expected = self::listOf($clause['values'] ?? Js::undefined());
            $result = false;
            foreach ($values as $a) {
                foreach ($expected as $v) {
                    if (self::matchOne($op, $a, $v)) {
                        $result = true;
                        break 2;
                    }
                }
            }
        }
        return Js::truthy(Js::get($clause, 'negate')) ? !$result : $result;
    }

    /** @param array<string, mixed> $ctx */
    private static function attr(array $ctx, string $path): mixed
    {
        if (array_key_exists($path, $ctx)) {
            return $ctx[$path];
        }
        // dotted paths: "account.plan"
        $cur = $ctx;
        foreach (explode('.', $path) as $part) {
            if (Js::isArray($cur)) {
                if ($part === 'length') {
                    $cur = count($cur);
                } elseif (preg_match('/^(0|[1-9]\d*)$/D', $part) && (int) $part < count($cur)) {
                    $cur = $cur[(int) $part];
                } else {
                    return Js::undefined();
                }
            } elseif (Js::isObject($cur) && Js::has($cur, $part)) {
                $cur = Js::get($cur, $part);
            } else {
                return Js::undefined();
            }
        }
        return $cur;
    }

    /** @return array{0: float, 1: float, 2: float}|null */
    private static function parseSemver(mixed $v): ?array
    {
        if (!is_string($v)) {
            return null;
        }
        if (!preg_match('/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/', Js::trim($v), $m)) {
            return null;
        }
        return [(float) $m[1], (float) (($m[2] ?? '') === '' ? 0 : $m[2]), (float) (($m[3] ?? '') === '' ? 0 : $m[3])];
    }

    private static function looseIn(mixed $actual, mixed $expected): bool
    {
        return Js::strictEquals($actual, $expected) || Js::string($actual) === Js::string($expected);
    }

    private static function matchOne(mixed $op, mixed $actual, mixed $expected): bool
    {
        switch ($op) {
            case 'in':
                return self::looseIn($actual, $expected);
            case 'notIn':
                return !self::looseIn($actual, $expected);
            case 'contains':
                return is_string($actual) && str_contains($actual, Js::string($expected));
            case 'startsWith':
                return is_string($actual) && str_starts_with($actual, Js::string($expected));
            case 'endsWith':
                return is_string($actual) && str_ends_with($actual, Js::string($expected));
            case 'matches':
                return is_string($actual) && self::regexTest(Js::string($expected), $actual);
            case 'lt':
                return Js::number($actual) < Js::number($expected);
            case 'lte':
                return Js::number($actual) <= Js::number($expected);
            case 'gt':
                return Js::number($actual) > Js::number($expected);
            case 'gte':
                return Js::number($actual) >= Js::number($expected);
            case 'semverEq':
            case 'semverLt':
            case 'semverGt':
                $a = self::parseSemver($actual);
                $b = self::parseSemver($expected);
                if ($a === null || $b === null) {
                    return false;
                }
                $c = 0.0;
                for ($i = 0; $i < 3; $i++) {
                    if ($a[$i] !== $b[$i]) {
                        $c = $a[$i] - $b[$i];
                        break;
                    }
                }
                return $op === 'semverEq' ? $c == 0 : ($op === 'semverLt' ? $c < 0 : $c > 0);
            case 'exists':
                return $actual !== null && !Js::isUndefined($actual);
            default:
                return false;
        }
    }

    /** `new RegExp(pattern).test(subject)`, unanchored. An invalid pattern never matches. */
    private static function regexTest(string $pattern, string $subject): bool
    {
        if (str_contains($pattern, "\x01")) {
            return false;
        }
        // D: "$" matches only at the very end, as in JS without the m flag.
        $r = @preg_match("\x01" . $pattern . "\x01uD", $subject);
        return $r === 1;
    }

    /** @return array{0: mixed, 1: bool} [variation, inRollout] */
    private static function resolveServe(mixed $serve, array $flag, array $ctx): array
    {
        if (!Js::isObject($serve)) {
            throw new \UnexpectedValueException('serve must be an object');
        }
        if (Js::has($serve, 'variation')) {
            return [Js::get($serve, 'variation'), false];
        }
        $rollout = self::listOf(Js::get($serve, 'rollout'));
        $total = 0.0;
        foreach ($rollout as $w) {
            $total += Js::max0(Js::get($w, 'weight'));
        }
        if (!($total > 0) && !is_nan($total)) {
            return [null, false];
        }
        $by = Js::coalesce(Js::get($serve, 'bucketBy'), 'key');
        $bv = self::attr($ctx, Js::string($by));
        $bucketValue = $bv === null || Js::isUndefined($bv) ? Js::string(Js::get($ctx, 'key')) : Js::string($bv);
        $seed = Js::coalesce(Js::get($serve, 'seed'), Js::get($flag, 'salt'), Js::get($flag, 'key'));
        $b = Hash::bucket(Js::string($seed), $bucketValue) * $total;
        $acc = 0.0;
        foreach ($rollout as $w) {
            $acc += Js::max0(Js::get($w, 'weight'));
            if ($b < $acc) {
                return [Js::get($w, 'variation'), true];
            }
        }
        if ($rollout === []) {
            throw new \UnexpectedValueException('empty rollout');
        }
        return [Js::get($rollout[count($rollout) - 1], 'variation'), true];
    }

    private static function result(array $flag, mixed $variationKey, EvalReason $reason, mixed $fallback): EvalResult
    {
        $cfg = $flag['config'] ?? null;
        $v = Js::get($cfg, 'version');
        $version = is_int($v) ? $v : (is_float($v) && is_finite($v) ? (int) $v : null);
        $key = Js::string(Js::get($flag, 'key'));
        foreach (self::listOf($flag['variations'] ?? Js::undefined()) as $variation) {
            $vk = Js::get($variation, 'key');
            if (Js::strictEquals($vk, $variationKey)) {
                $value = Js::get($variation, 'value');
                // A variation with no value serves undefined in JS, which JSON turns into null.
                return new EvalResult($key, Js::isUndefined($value) ? null : $value, is_string($vk) ? $vk : Js::string($vk), $reason, $version);
            }
        }
        return new EvalResult($key, $fallback, null, EvalReason::error(EvalReason::MALFORMED_FLAG), $version);
    }

    /** @return list<mixed> */
    private static function listOf(mixed $v): array
    {
        if (Js::isArray($v)) {
            return $v;
        }
        throw new \UnexpectedValueException('expected a list');
    }

    /**
     * JS `Object.entries` order: integer-like keys ascending first, then insertion order. Keys come back as strings
     * (PHP turns "10" into the int 10).
     *
     * @return list<array{0: string, 1: mixed}>
     */
    private static function entries(array $m): array
    {
        $ints = [];
        $rest = [];
        foreach ($m as $k => $v) {
            if (is_int($k) && $k >= 0 && $k < 4294967295) {
                $ints[] = [$k, $v];
            } else {
                $rest[] = [(string) $k, $v];
            }
        }
        usort($ints, static fn ($a, $b) => $a[0] <=> $b[0]);
        return array_merge(array_map(static fn ($e) => [(string) $e[0], $e[1]], $ints), $rest);
    }
}
