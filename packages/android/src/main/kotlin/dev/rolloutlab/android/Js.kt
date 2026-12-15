package dev.rolloutlab.android

import java.math.BigDecimal
import java.util.Locale

/**
 * JavaScript value semantics that evaluation depends on.
 *
 * Rollout Lab's evaluation rules are defined by `@rolloutlab/core` (TypeScript). Operators there use JS coercions such
 * as `String(x)` and `Number(x)`, so this reproduces them for the JSON values a context or flag can hold. Every SDK
 * must give the same answer as core.
 */
internal object Js {
    /** An absent attribute, which JS sees as `undefined` (unlike an explicit `null`). */
    object Undefined {
        override fun toString() = "undefined"
    }

    /** JS `String(value)`. */
    fun string(v: Any?): String = when (v) {
        Undefined -> "undefined"
        null -> "null"
        is String -> v
        is Boolean -> if (v) "true" else "false"
        is Number -> numberToString(v.toDouble())
        is Char -> v.toString()
        is List<*> -> v.joinToString(",") { if (it == null || it === Undefined) "" else string(it) }
        is Array<*> -> string(v.asList())
        is Map<*, *> -> "[object Object]"
        else -> v.toString()
    }

    /**
     * JS `Number.prototype.toString()`: the shortest digits that round-trip, laid out in fixed notation between 1e-7
     * and 1e21 and in exponential notation outside. Computed here rather than with `Double.toString`, whose digits
     * differ between JVM and Android runtime versions.
     */
    fun numberToString(d: Double): String {
        if (d.isNaN()) return "NaN"
        if (d.isInfinite()) return if (d > 0) "Infinity" else "-Infinity"
        if (d == 0.0) return "0"
        val negative = d < 0
        val a = Math.abs(d)
        var digits = ""
        var exp = 0
        if (a == Math.floor(a) && a < 9007199254740992.0) {
            // integers below 2^53 are exact, and their digits are already the shortest
            digits = BigDecimal(a).toPlainString()
            exp = digits.length - 1
        } else {
            for (p in 0..16) {
                val s = String.format(Locale.ROOT, "%.${p}e", a)
                if (s.toDouble() == a) {
                    val e = s.indexOf('e')
                    digits = s.substring(0, e).replace(".", "")
                    exp = s.substring(e + 1).toInt()
                    break
                }
            }
        }
        digits = digits.trimEnd('0')
        if (digits.isEmpty()) return "0"
        val k = digits.length
        val n = exp + 1 // position of the decimal point relative to the start of digits
        val out = when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> {
                val e1 = n - 1
                val sign = if (e1 < 0) "-" else "+"
                if (k == 1) "${digits}e$sign${Math.abs(e1)}" else "${digits[0]}.${digits.substring(1)}e$sign${Math.abs(e1)}"
            }
        }
        return if (negative) "-$out" else out
    }

    private val DECIMAL = Regex("^[+-]?(?:Infinity|(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)$")
    private val RADIX = Regex("^0([xXoObB])([0-9a-fA-F]+)$")

    // JS String.prototype.trim() whitespace: WhiteSpace + LineTerminator.
    private fun isJsSpace(c: Char): Boolean =
        c == '\t' || c == '\n' || c == '\u000b' || c == '\u000c' || c == '\r' || c == ' ' || c == ' ' ||
            c == ' ' || c in ' '..' ' || c == ' ' || c == ' ' || c == ' ' ||
            c == ' ' || c == '　' || c == '﻿'

    fun trim(s: String): String = s.trim { isJsSpace(it) }

    /** JS `Number(value)`. */
    fun number(v: Any?): Double = when (v) {
        Undefined -> Double.NaN
        null -> 0.0
        is Boolean -> if (v) 1.0 else 0.0
        is Number -> v.toDouble()
        is String -> {
            val s = trim(v)
            when {
                s.isEmpty() -> 0.0
                DECIMAL.matches(s) ->
                    if (s.endsWith("Infinity")) {
                        if (s.startsWith("-")) Double.NEGATIVE_INFINITY else Double.POSITIVE_INFINITY
                    } else {
                        s.toDouble()
                    }
                else -> {
                    val m = RADIX.matchEntire(s)
                    if (m == null) {
                        Double.NaN
                    } else {
                        val radix = when (m.groupValues[1].lowercase()) {
                            "x" -> 16
                            "o" -> 8
                            else -> 2
                        }
                        try {
                            java.math.BigInteger(m.groupValues[2], radix).toDouble()
                        } catch (_: NumberFormatException) {
                            Double.NaN
                        }
                    }
                }
            }
        }
        is List<*> -> number(string(v))
        else -> Double.NaN
    }

    /** JS `typeof` for JSON values. */
    fun typeOf(v: Any?): String = when (v) {
        Undefined -> "undefined"
        is Boolean -> "boolean"
        is Number -> "number"
        is String -> "string"
        else -> "object"
    }

    /** JS truthiness for JSON values. */
    fun truthy(v: Any?): Boolean = when (v) {
        null, Undefined -> false
        is Boolean -> v
        is Number -> v.toDouble().let { it != 0.0 && !it.isNaN() }
        is String -> v.isNotEmpty()
        else -> true
    }

    /** JS `===` for JSON values (objects and arrays compare by identity). */
    fun strictEquals(a: Any?, b: Any?): Boolean {
        if (a is Number && b is Number) return a.toDouble() == b.toDouble()
        if (a == null || b == null || a === Undefined || b === Undefined) return a === b
        if ((a is String && b is String) || (a is Boolean && b is Boolean)) return a == b
        return a === b
    }

    /** JS `Math.max(0, Number(x))` (NaN stays NaN). */
    fun max0(x: Any?): Double {
        val n = number(x)
        if (n.isNaN()) return n
        return if (n > 0) n else 0.0
    }
}
