<?php

declare(strict_types=1);

namespace RolloutLab;

/**
 * Deterministic bucketing. Same (seed, flag, context) gives the same bucket on every platform, so server, browser
 * and mobile SDKs always agree. Port of packages/core/src/hash.ts: 32-bit FNV-1a over UTF-16 code units (two bytes
 * each), then murmur3's fmix32 finaliser. Never change its output.
 */
final class Hash
{
    /** Unsigned 32-bit hash of a UTF-8 string, computed over its UTF-16 code units like JavaScript. */
    public static function hash32(string $input): int
    {
        $h = 0x811c9dc5;
        foreach (self::utf16Units($input) as $c) {
            $h ^= $c & 0xff;
            $h = self::imul($h, 0x01000193);
            $h ^= $c >> 8;
            $h = self::imul($h, 0x01000193);
        }
        $h ^= $h >> 16;
        $h = self::imul($h, 0x85ebca6b);
        $h ^= $h >> 13;
        $h = self::imul($h, 0xc2b2ae35);
        $h ^= $h >> 16;
        return $h;
    }

    /** A bucket in [0, 1). */
    public static function bucket(string $seed, string $bucketValue): float
    {
        return self::hash32($seed . ':' . $bucketValue) / 4294967296.0;
    }

    /**
     * 32-bit multiply, keeping the low 32 bits (JS `Math.imul`, unsigned). Split in 16-bit halves so the product
     * never overflows PHP's 64-bit ints into floats.
     */
    private static function imul(int $a, int $b): int
    {
        $lo = $a * ($b & 0xffff);
        $hi = (($a * ($b >> 16)) & 0xffff) << 16;
        return ($lo + $hi) & 0xffffffff;
    }

    /**
     * UTF-16 code units of a UTF-8 string.
     *
     * @return list<int>
     */
    public static function utf16Units(string $s): array
    {
        if ($s === '') {
            return [];
        }
        if (preg_match('/^[\x00-\x7f]*$/D', $s)) {
            return array_values(unpack('C*', $s));
        }
        if (function_exists('mb_convert_encoding') && mb_check_encoding($s, 'UTF-8')) {
            $u = mb_convert_encoding($s, 'UTF-16LE', 'UTF-8');
            return array_values(unpack('v*', $u));
        }
        return self::utf16UnitsSlow($s);
    }

    /**
     * Pure-PHP fallback for hosts without mbstring. Invalid bytes become U+FFFD, as in a JS string decoded from
     * the same bytes.
     *
     * @return list<int>
     */
    public static function utf16UnitsSlow(string $s): array
    {
        $out = [];
        $len = strlen($s);
        $i = 0;
        while ($i < $len) {
            $b = ord($s[$i]);
            if ($b < 0x80) {
                $cp = $b;
                $n = 0;
            } elseif ($b >= 0xc2 && $b <= 0xdf) {
                $cp = $b & 0x1f;
                $n = 1;
            } elseif ($b >= 0xe0 && $b <= 0xef) {
                $cp = $b & 0x0f;
                $n = 2;
            } elseif ($b >= 0xf0 && $b <= 0xf4) {
                $cp = $b & 0x07;
                $n = 3;
            } else {
                $out[] = 0xfffd;
                $i++;
                continue;
            }
            $ok = $i + $n < $len || $n === 0;
            for ($j = 1; $ok && $j <= $n; $j++) {
                $c = ord($s[$i + $j]);
                if (($c & 0xc0) !== 0x80) {
                    $ok = false;
                    break;
                }
                $cp = ($cp << 6) | ($c & 0x3f);
            }
            if (!$ok || ($n === 2 && $cp < 0x800) || ($n === 3 && ($cp < 0x10000 || $cp > 0x10ffff)) || ($cp >= 0xd800 && $cp <= 0xdfff)) {
                $out[] = 0xfffd;
                $i++;
                continue;
            }
            $i += $n + 1;
            if ($cp >= 0x10000) {
                $cp -= 0x10000;
                $out[] = 0xd800 | ($cp >> 10);
                $out[] = 0xdc00 | ($cp & 0x3ff);
            } else {
                $out[] = $cp;
            }
        }
        return $out;
    }
}
