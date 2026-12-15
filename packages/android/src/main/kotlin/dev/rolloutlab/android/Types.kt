package dev.rolloutlab.android

/**
 * The thing being evaluated: a user, device, account or request.
 *
 * `key` is required and is what percentage rollouts bucket on by default. Any other attribute (`plan`, `country`,
 * `appVersion`, nested maps for dotted paths such as `account.plan`) can be used in targeting rules. Values must be
 * JSON-compatible: strings, numbers, booleans, null, lists and maps.
 */
public typealias EvalContext = Map<String, Any?>

/** Builds an [EvalContext]: `context("user-42", "plan" to "pro", "country" to "DE")`. */
public fun context(key: String, vararg attributes: Pair<String, Any?>): EvalContext =
    linkedMapOf<String, Any?>("key" to key).apply { putAll(attributes) }

/** Why a flag returned the value it did. */
public enum class ReasonKind {
    OFF,
    TARGET_MATCH,
    RULE_MATCH,
    FALLTHROUGH,
    ERROR,
}

/** What went wrong when [EvalReason.kind] is [ReasonKind.ERROR]. */
public enum class ErrorKind {
    FLAG_NOT_FOUND,
    MALFORMED_FLAG,
    WRONG_TYPE,
}

/** The reason part of an [EvalResult]. */
public data class EvalReason(
    val kind: ReasonKind,
    /** The matching rule's id, for [ReasonKind.RULE_MATCH]. */
    val ruleId: String? = null,
    /** True when the value came from a percentage rollout (eligible for experiments). */
    val inRollout: Boolean? = null,
    val errorKind: ErrorKind? = null,
) {
    /** The same shape as the reason in the API and in `@rolloutlab/js`. */
    public fun toMap(): Map<String, Any?> = buildMap {
        put("kind", kind.name)
        if (ruleId != null) put("ruleId", ruleId)
        if (inRollout != null) put("inRollout", inRollout)
        if (errorKind != null) put("errorKind", errorKind.name)
    }

    /** `RULE_MATCH paid-plans`, `FALLTHROUGH rollout`, `ERROR FLAG_NOT_FOUND`… */
    override fun toString(): String =
        listOfNotNull(kind.name, ruleId, if (inRollout == true) "rollout" else null, errorKind?.name).joinToString(" ")

    public companion object {
        internal fun error(kind: ErrorKind) = EvalReason(ReasonKind.ERROR, errorKind = kind)

        internal fun fromMap(m: Map<*, *>): EvalReason = EvalReason(
            kind = ReasonKind.entries.firstOrNull { it.name == m["kind"] } ?: ReasonKind.ERROR,
            ruleId = m["ruleId"] as? String,
            inRollout = m["inRollout"] as? Boolean,
            errorKind = ErrorKind.entries.firstOrNull { it.name == m["errorKind"] },
        )
    }
}

/**
 * A flag's value for one context, with the variation and the reason.
 *
 * [value] is a `Boolean`, `String`, `Double` (every JSON number), `null`, `Map<String, Any?>` or `List<Any?>`, or
 * your fallback when the reason is [ReasonKind.ERROR].
 */
public data class EvalResult(
    val flagKey: String,
    val value: Any?,
    /** The served variation's key, or null when the fallback was returned. */
    val variation: String?,
    val reason: EvalReason,
    /** The flag config version this result came from, when known. */
    val version: Int? = null,
) {
    internal fun toMap(): Map<String, Any?> = buildMap {
        put("flagKey", flagKey)
        put("value", value)
        put("variation", variation)
        put("reason", reason.toMap())
        if (version != null) put("version", version)
    }

    internal companion object {
        fun fromMap(key: String, m: Map<*, *>): EvalResult = EvalResult(
            flagKey = m["flagKey"] as? String ?: key,
            value = m["value"],
            variation = m["variation"] as? String,
            reason = (m["reason"] as? Map<*, *>)?.let { EvalReason.fromMap(it) } ?: EvalReason.error(ErrorKind.MALFORMED_FLAG),
            version = (m["version"] as? Number)?.toInt(),
        )
    }
}

/** A failed request to the Rollout Lab API, passed to `onError`. Flag reads never throw. */
public class RolloutlabException(message: String, cause: Throwable? = null) : Exception("rolloutlab: $message", cause)
