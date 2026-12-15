package dev.rolloutlab.android

/**
 * Deterministic bucketing, identical to `packages/core/src/hash.ts`.
 *
 * 32-bit FNV-1a over UTF-16 code units (low byte, then high byte), followed by murmur3's fmix32 finaliser. Kotlin
 * strings are UTF-16, so each [Char] is one code unit, exactly as JavaScript sees it. Int multiplication wraps at 32
 * bits like `Math.imul`.
 */
public object Bucketing {
    /** 32-bit unsigned hash of [input], as a non-negative [Long]. */
    @JvmStatic
    public fun hash32(input: String): Long {
        var h = 0x811c9dc5.toInt()
        for (ch in input) {
            val c = ch.code
            h = h xor (c and 0xff)
            h *= 0x01000193
            h = h xor (c ushr 8)
            h *= 0x01000193
        }
        h = h xor (h ushr 16)
        h *= 0x85ebca6b.toInt()
        h = h xor (h ushr 13)
        h *= 0xc2b2ae35.toInt()
        h = h xor (h ushr 16)
        return h.toLong() and 0xffffffffL
    }

    /** A bucket in [0, 1) for [bucketValue] under [seed]. */
    @JvmStatic
    public fun bucket(seed: String, bucketValue: String): Double = hash32("$seed:$bucketValue") / 4294967296.0
}
