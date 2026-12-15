package dev.rolloutlab.android

import dev.rolloutlab.android.Js.Undefined

/**
 * Port of `packages/core/src/evaluate.ts`. Keep the two in step: the shared cases generated from core
 * (`packages/dart/test/fixtures/sdk_cases.json`) must keep passing.
 *
 * Flags are evaluated as decoded JSON (the `/sdk/v1/flags` payload) rather than typed models, so malformed configs
 * behave exactly as they do in core instead of failing to parse.
 */
public object Evaluator {
    private fun get(map: Any?, key: String): Any? =
        if (map is Map<*, *> && map.containsKey(key)) map[key] else Undefined

    private fun attr(ctx: Map<*, *>, path: String): Any? {
        if (ctx.containsKey(path)) return ctx[path]
        // dotted paths: "account.plan"
        var cur: Any? = ctx
        for (part in path.split('.')) {
            cur = when {
                cur is Map<*, *> && cur.containsKey(part) -> cur[part]
                cur is List<*> -> {
                    val i = part.toIntOrNull()
                    when {
                        part == "length" -> cur.size.toDouble()
                        i != null && i >= 0 && i.toString() == part && i < cur.size -> cur[i]
                        else -> return Undefined
                    }
                }
                else -> return Undefined
            }
        }
        return cur
    }

    private val SEMVER = Regex("^v?(\\d+)(?:\\.(\\d+))?(?:\\.(\\d+))?")

    private fun parseSemver(v: Any?): DoubleArray? {
        if (v !is String) return null
        val m = SEMVER.find(Js.trim(v)) ?: return null
        return DoubleArray(3) { i -> m.groupValues[i + 1].ifEmpty { "0" }.toDouble() }
    }

    private fun cmpSemver(a: DoubleArray, b: DoubleArray): Double {
        for (i in 0 until 3) if (a[i] != b[i]) return a[i] - b[i]
        return 0.0
    }

    private fun looseIn(actual: Any?, expected: Any?) =
        Js.strictEquals(actual, expected) || Js.string(actual) == Js.string(expected)

    private fun matchOne(op: Any?, actual: Any?, expected: Any?): Boolean = when (op) {
        "in" -> looseIn(actual, expected)
        "notIn" -> !looseIn(actual, expected)
        "contains" -> actual is String && actual.contains(Js.string(expected))
        "startsWith" -> actual is String && actual.startsWith(Js.string(expected))
        "endsWith" -> actual is String && actual.endsWith(Js.string(expected))
        "matches" -> actual is String && try {
            Regex(Js.string(expected)).containsMatchIn(actual)
        } catch (_: Exception) {
            false
        }
        "lt" -> Js.number(actual) < Js.number(expected)
        "lte" -> Js.number(actual) <= Js.number(expected)
        "gt" -> Js.number(actual) > Js.number(expected)
        "gte" -> Js.number(actual) >= Js.number(expected)
        "semverEq", "semverLt", "semverGt" -> {
            val a = parseSemver(actual)
            val b = parseSemver(expected)
            if (a == null || b == null) {
                false
            } else {
                val c = cmpSemver(a, b)
                when (op) {
                    "semverEq" -> c == 0.0
                    "semverLt" -> c < 0
                    else -> c > 0
                }
            }
        }
        "exists" -> actual != null && actual !== Undefined
        else -> false
    }

    private fun list(v: Any?): List<*> = v as? List<*> ?: throw IllegalArgumentException("expected a list")

    /** Whether one targeting clause (decoded JSON) matches [ctx]. */
    @JvmStatic
    public fun clauseMatches(clause: Map<*, *>, ctx: EvalContext): Boolean {
        val op = clause["op"]
        val actual = attr(ctx, Js.string(get(clause, "attribute")))
        val result = when {
            op == "exists" -> matchOne("exists", actual, null)
            actual === Undefined -> op == "notIn"
            op == "notIn" -> {
                val values = actual as? List<*> ?: listOf(actual)
                val expected = list(clause["values"])
                values.all { a -> expected.all { v -> matchOne("notIn", a, v) } }
            }
            else -> {
                // arrays in context match if any element matches any value
                val values = actual as? List<*> ?: listOf(actual)
                val expected = list(clause["values"])
                values.any { a -> expected.any { v -> matchOne(op, a, v) } }
            }
        }
        return if (Js.truthy(get(clause, "negate"))) !result else result
    }

    private class Served(val variation: Any?, val inRollout: Boolean)

    private fun resolveServe(serve: Any?, flag: Map<*, *>, ctx: EvalContext): Served {
        if (serve !is Map<*, *>) throw IllegalArgumentException("serve must be an object")
        if (serve.containsKey("variation")) return Served(serve["variation"], false)
        val rollout = list(serve["rollout"]).map { it as Map<*, *> }
        var total = 0.0
        for (w in rollout) total += Js.max0(get(w, "weight"))
        if (!(total > 0)) return Served(null, false)
        val by = serve["bucketBy"] ?: "key"
        val bv = attr(ctx, Js.string(by))
        val bucketValue = if (bv == null || bv === Undefined) Js.string(attr(ctx, "key")) else Js.string(bv)
        val seed = serve["seed"] ?: flag["salt"] ?: flag["key"]
        val b = Bucketing.bucket(Js.string(seed ?: Undefined), bucketValue) * total
        var acc = 0.0
        for (w in rollout) {
            acc += Js.max0(get(w, "weight"))
            if (b < acc) return Served(get(w, "variation"), true)
        }
        if (rollout.isEmpty()) throw IllegalArgumentException("empty rollout")
        return Served(get(rollout.last(), "variation"), true)
    }

    private fun version(flag: Map<*, *>): Int? = (get(flag["config"], "version") as? Number)?.toInt()

    private fun key(flag: Map<*, *>): String = Js.string(get(flag, "key"))

    private fun result(flag: Map<*, *>, variationKey: Any?, reason: EvalReason, fallback: Any?): EvalResult {
        for (v in list(flag["variations"])) {
            val vk = get(v, "key")
            if (Js.strictEquals(vk, variationKey)) {
                // a variation with no `value` serves undefined in JS, which JSON turns into null
                val value = get(v, "value").let { if (it === Undefined) null else it }
                return EvalResult(key(flag), value, vk as? String ?: Js.string(vk), reason, version(flag))
            }
        }
        return EvalResult(key(flag), fallback, null, EvalReason.error(ErrorKind.MALFORMED_FLAG), version(flag))
    }

    /** JS `Object.entries` order: integer-like keys ascending first, then insertion order. */
    private fun entries(m: Map<*, *>): List<Map.Entry<Any?, Any?>> {
        val ints = ArrayList<Map.Entry<Any?, Any?>>()
        val rest = ArrayList<Map.Entry<Any?, Any?>>()
        for (e in m.entries) {
            @Suppress("UNCHECKED_CAST")
            e as Map.Entry<Any?, Any?>
            val k = e.key.toString()
            val i = k.toLongOrNull()
            if (i != null && i >= 0 && i < 4294967295L && i.toString() == k) ints.add(e) else rest.add(e)
        }
        ints.sortBy { it.key.toString().toLong() }
        return ints + rest
    }

    private fun ruleId(id: Any?): String? = if (id == null || id === Undefined) null else Js.string(id)

    /**
     * Evaluate one flag (a decoded `FlagSnapshot` from `/sdk/v1/flags`) for one context.
     *
     * Pure and synchronous. Never throws: a flag that can't be evaluated returns [fallback] with an
     * `ERROR` / `MALFORMED_FLAG` reason.
     */
    @JvmStatic
    @JvmOverloads
    public fun evaluate(flag: Map<String, Any?>?, ctx: EvalContext, fallback: Any? = null): EvalResult {
        if (flag == null) return EvalResult("", fallback, null, EvalReason.error(ErrorKind.FLAG_NOT_FOUND))
        return try {
            val cfg = flag["config"] as? Map<*, *> ?: throw IllegalArgumentException("missing config")
            if (!Js.truthy(get(cfg, "enabled"))) {
                return result(flag, get(cfg, "offVariation"), EvalReason(ReasonKind.OFF), fallback)
            }

            val targets = cfg["targets"]
            if (targets != null) {
                if (targets !is Map<*, *>) throw IllegalArgumentException("targets must be an object")
                val key = attr(ctx, "key")
                for (e in entries(targets)) {
                    if (list(e.value).any { Js.strictEquals(it, key) }) {
                        return result(flag, e.key, EvalReason(ReasonKind.TARGET_MATCH), fallback)
                    }
                }
            }

            val rules = cfg["rules"]
            if (rules != null) {
                for (rule in list(rules)) {
                    if (rule !is Map<*, *>) throw IllegalArgumentException("rule must be an object")
                    if (list(rule["clauses"]).all { clauseMatches(it as Map<*, *>, ctx) }) {
                        val s = resolveServe(rule["serve"], flag, ctx)
                        return result(
                            flag,
                            s.variation,
                            EvalReason(ReasonKind.RULE_MATCH, ruleId = ruleId(get(rule, "id")), inRollout = s.inRollout),
                            fallback,
                        )
                    }
                }
            }

            val s = resolveServe(cfg["fallthrough"], flag, ctx)
            result(flag, s.variation, EvalReason(ReasonKind.FALLTHROUGH, inRollout = s.inRollout), fallback)
        } catch (_: Exception) {
            EvalResult(flag["key"] as? String ?: "", fallback, null, EvalReason.error(ErrorKind.MALFORMED_FLAG))
        }
    }
}
