<?php

declare(strict_types=1);

namespace RolloutLab\Internal;

/**
 * JavaScript value semantics that evaluation depends on.
 *
 * Rollout Lab's evaluation rules are defined by @rolloutlab/core (TypeScript). Its operators use JS coercions such
 * as `String(x)` and `Number(x)`, so this class reproduces them for the JSON values a context or flag can hold.
 * Every SDK must give the same answer as core.
 *
 * Values are decoded JSON: a PHP list is a JS array, any other PHP array (or an object) is a JS object, and
 * {@see Js::undefined()} stands for a property that is absent, which JS treats differently from `null`.
 *
 * @internal
 */
final class Js
{
    private static ?object $undefined = null;

    /** The marker for an absent value (JS `undefined`). */
    public static function undefined(): object
    {
        return self::$undefined ??= new class {
            public function __toString(): string
            {
                return 'undefined';
            }
        };
    }

    public static function isUndefined(mixed $v): bool
    {
        return $v === self::undefined();
    }

    /** JS `Array.isArray` for decoded JSON. An empty PHP array counts as an array. */
    public static function isArray(mixed $v): bool
    {
        return is_array($v) && array_is_list($v);
    }

    /** True for JS objects (not arrays) in decoded JSON. */
    public static function isObject(mixed $v): bool
    {
        return (is_array($v) && !array_is_list($v)) || ($v instanceof \stdClass);
    }

    /** `key in obj` for a JS object, as decoded JSON. */
    public static function has(mixed $obj, string $key): bool
    {
        if (is_array($obj)) {
            return array_key_exists($key, $obj);
        }
        if ($obj instanceof \stdClass) {
            return property_exists($obj, $key);
        }
        return false;
    }

    /** `obj[key]`, or undefined when absent. */
    public static function get(mixed $obj, string $key): mixed
    {
        if (is_array($obj)) {
            return array_key_exists($key, $obj) ? $obj[$key] : self::undefined();
        }
        if ($obj instanceof \stdClass) {
            return property_exists($obj, $key) ? $obj->{$key} : self::undefined();
        }
        return self::undefined();
    }

    /** `a ?? b`: null and undefined both fall through. */
    public static function coalesce(mixed ...$values): mixed
    {
        foreach ($values as $v) {
            if ($v !== null && !self::isUndefined($v)) {
                return $v;
            }
        }
        return self::undefined();
    }

    /** JS `String(value)`. */
    public static function string(mixed $v): string
    {
        if (self::isUndefined($v)) {
            return 'undefined';
        }
        if ($v === null) {
            return 'null';
        }
        if (is_string($v)) {
            return $v;
        }
        if (is_bool($v)) {
            return $v ? 'true' : 'false';
        }
        if (is_int($v)) {
            return (string) $v;
        }
        if (is_float($v)) {
            return self::numberToString($v);
        }
        if (self::isArray($v)) {
            return implode(',', array_map(
                static fn ($e) => $e === null || self::isUndefined($e) ? '' : self::string($e),
                $v,
            ));
        }
        return '[object Object]';
    }

    /**
     * JS `Number.prototype.toString()` for doubles: shortest round-trip digits, with the fixed/exponential switch
     * at 1e21 and 1e-7 that JS uses.
     */
    public static function numberToString(float $d): string
    {
        if (is_nan($d)) {
            return 'NaN';
        }
        if (is_infinite($d)) {
            return $d > 0 ? 'Infinity' : '-Infinity';
        }
        if ($d == 0.0) {
            return '0';
        }
        $negative = $d < 0;
        $abs = abs($d);
        // Shortest mantissa that round-trips, like JS.
        $digits = '';
        $exp = 0;
        for ($p = 0; $p <= 17; $p++) {
            $s = sprintf('%.' . $p . 'e', $abs);
            if ((float) $s === $abs) {
                [$mant, $e] = explode('e', $s);
                $digits = str_replace('.', '', $mant);
                $exp = (int) $e;
                break;
            }
        }
        $digits = rtrim($digits, '0');
        if ($digits === '') {
            return '0';
        }
        $k = strlen($digits);
        $n = $exp + 1; // position of the decimal point relative to the start of $digits
        if ($k <= $n && $n <= 21) {
            $out = $digits . str_repeat('0', $n - $k);
        } elseif (0 < $n && $n <= 21) {
            $out = substr($digits, 0, $n) . '.' . substr($digits, $n);
        } elseif (-6 < $n && $n <= 0) {
            $out = '0.' . str_repeat('0', -$n) . $digits;
        } else {
            $e1 = $n - 1;
            $sign = $e1 < 0 ? '-' : '+';
            $out = $k === 1
                ? $digits . 'e' . $sign . abs($e1)
                : $digits[0] . '.' . substr($digits, 1) . 'e' . $sign . abs($e1);
        }
        return $negative ? '-' . $out : $out;
    }

    /** JS `Number(value)`. */
    public static function number(mixed $v): float
    {
        if (self::isUndefined($v)) {
            return NAN;
        }
        if ($v === null) {
            return 0.0;
        }
        if (is_bool($v)) {
            return $v ? 1.0 : 0.0;
        }
        if (is_int($v) || is_float($v)) {
            return (float) $v;
        }
        if (is_string($v)) {
            $s = self::trim($v);
            if ($s === '') {
                return 0.0;
            }
            if (preg_match('/^[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/D', $s)) {
                if (str_ends_with($s, 'Infinity')) {
                    return $s[0] === '-' ? -INF : INF;
                }
                return (float) $s;
            }
            if (preg_match('/^0([xXoObB])([0-9a-fA-F]+)$/D', $s, $m)) {
                $radix = match (strtolower($m[1])) {
                    'x' => 16,
                    'o' => 8,
                    default => 2,
                };
                $valid = match ($radix) {
                    16 => '/^[0-9a-fA-F]+$/D',
                    8 => '/^[0-7]+$/D',
                    default => '/^[01]+$/D',
                };
                if (!preg_match($valid, $m[2])) {
                    return NAN;
                }
                $n = 0.0;
                foreach (str_split(strtolower($m[2])) as $c) {
                    $n = $n * $radix + (float) hexdec($c);
                }
                return $n;
            }
            return NAN;
        }
        if (self::isArray($v)) {
            return self::number(self::string($v));
        }
        return NAN;
    }

    /** JS `String.prototype.trim` (whitespace and line terminators, including Unicode spaces). */
    public static function trim(string $s): string
    {
        $r = preg_replace('/^[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]+|[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]+$/u', '', $s);
        return $r ?? trim($s);
    }

    /** JS `typeof` for decoded JSON. */
    public static function typeOf(mixed $v): string
    {
        return match (true) {
            self::isUndefined($v) => 'undefined',
            is_bool($v) => 'boolean',
            is_int($v), is_float($v) => 'number',
            is_string($v) => 'string',
            default => 'object',
        };
    }

    /** JS truthiness for decoded JSON. */
    public static function truthy(mixed $v): bool
    {
        if ($v === null || self::isUndefined($v)) {
            return false;
        }
        if (is_bool($v)) {
            return $v;
        }
        if (is_int($v) || is_float($v)) {
            return $v != 0 && !is_nan((float) $v);
        }
        if (is_string($v)) {
            return $v !== '';
        }
        return true;
    }

    /** JS `===` for decoded JSON. Arrays and objects compare by identity, so two decoded values never match. */
    public static function strictEquals(mixed $a, mixed $b): bool
    {
        if ((is_int($a) || is_float($a)) && (is_int($b) || is_float($b))) {
            return (float) $a === (float) $b;
        }
        if ($a === null || $b === null || self::isUndefined($a) || self::isUndefined($b)) {
            return $a === $b;
        }
        if ((is_string($a) && is_string($b)) || (is_bool($a) && is_bool($b))) {
            return $a === $b;
        }
        return false;
    }

    /** JS `Math.max(0, x)` with `Number` coercion (NaN stays NaN). */
    public static function max0(mixed $x): float
    {
        $n = self::number($x);
        if (is_nan($n)) {
            return $n;
        }
        return $n > 0 ? $n : 0.0;
    }
}
