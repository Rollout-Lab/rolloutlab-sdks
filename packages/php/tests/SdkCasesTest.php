<?php

declare(strict_types=1);

namespace RolloutLab\Tests;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use RolloutLab\Evaluator;
use RolloutLab\Hash;

/**
 * Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts in the Rollout Lab
 * repo). tests/fixtures/sdk_cases.json is a copy of packages/dart/test/fixtures/sdk_cases.json; core's test keeps
 * both in step.
 */
final class SdkCasesTest extends TestCase
{
    private static ?array $cases = null;

    private static function cases(): array
    {
        return self::$cases ??= json_decode((string) file_get_contents(__DIR__ . '/fixtures/sdk_cases.json'), true, 512, JSON_THROW_ON_ERROR);
    }

    public function testSuiteVersion(): void
    {
        self::assertSame(1, self::cases()['version']);
    }

    public static function hashCases(): iterable
    {
        foreach (self::cases()['hash'] as $i => $c) {
            yield "#$i " . json_encode(mb_substr($c['input'], 0, 40)) => [$c['input'], $c['hash32']];
        }
    }

    #[DataProvider('hashCases')]
    public function testHash32(string $input, int $expected): void
    {
        self::assertSame($expected, Hash::hash32($input));
        // The pure-PHP UTF-16 path (hosts without mbstring) must agree.
        self::assertSame(Hash::utf16Units($input), Hash::utf16UnitsSlow($input));
    }

    public static function bucketCases(): iterable
    {
        foreach (self::cases()['bucket'] as $i => $c) {
            yield "#$i " . json_encode($c['seed']) . ' / ' . json_encode($c['value']) => [$c['seed'], $c['value'], (float) $c['bucket']];
        }
    }

    #[DataProvider('bucketCases')]
    public function testBucket(string $seed, string $value, float $expected): void
    {
        self::assertSame($expected, Hash::bucket($seed, $value));
    }

    public static function evaluationCases(): iterable
    {
        foreach (self::cases()['evaluations'] as $c) {
            yield $c['name'] => [$c];
        }
    }

    #[DataProvider('evaluationCases')]
    public function testEvaluate(array $c): void
    {
        $r = Evaluator::evaluate($c['flag'] ?? null, $c['context'], $c['fallback'] ?? null);
        $actual = ['value' => $r->value, 'variation' => $r->variation, 'reason' => $r->reason->toArray()];
        self::assertSame(self::normalize($c['expected']), self::normalize($actual));
    }

    /** Compare as JSON so 1 and 1.0 (one JS number) are equal and key order inside objects doesn't matter. */
    private static function normalize(mixed $v): string
    {
        $sort = static function (mixed $x) use (&$sort): mixed {
            if (!is_array($x)) {
                return is_float($x) && floor($x) == $x && abs($x) < 1e15 ? (int) $x : $x;
            }
            if (!array_is_list($x)) {
                ksort($x);
            }
            return array_map($sort, $x);
        };
        return json_encode($sort($v), JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION);
    }
}
