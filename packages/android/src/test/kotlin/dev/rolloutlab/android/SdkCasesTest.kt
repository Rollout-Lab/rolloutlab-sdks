package dev.rolloutlab.android

import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import java.io.File
import kotlin.test.assertEquals

/**
 * Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts). The build points
 * `rolloutlab.sdkCases` at packages/dart/test/fixtures/sdk_cases.json, the one checked-in copy every SDK shares.
 */
class SdkCasesTest {
    private val cases: Map<*, *> by lazy {
        val path = System.getProperty("rolloutlab.sdkCases") ?: "../dart/test/fixtures/sdk_cases.json"
        Json.parse(File(path).readText()) as Map<*, *>
    }

    private fun list(name: String) = (cases[name] as List<*>).map { it as Map<*, *> }

    private fun label(s: String) = Json.stringify(if (s.length > 40) s.substring(0, 40) + "…" else s)

    @Test
    fun `suite version`() = assertEquals(1.0, cases["version"])

    @TestFactory
    fun hash32() = list("hash").map { c ->
        val input = c["input"] as String
        DynamicTest.dynamicTest(label(input)) {
            assertEquals((c["hash32"] as Double).toLong(), Bucketing.hash32(input))
        }
    }

    @TestFactory
    fun bucket() = list("bucket").map { c ->
        DynamicTest.dynamicTest("${label(c["seed"] as String)} / ${label(c["value"] as String)}") {
            assertEquals(c["bucket"] as Double, Bucketing.bucket(c["seed"] as String, c["value"] as String))
        }
    }

    @TestFactory
    fun evaluate() = list("evaluations").map { c ->
        DynamicTest.dynamicTest(c["name"] as String) {
            @Suppress("UNCHECKED_CAST")
            val r = Evaluator.evaluate(c["flag"] as Map<String, Any?>?, c["context"] as Map<String, Any?>, c["fallback"])
            val expected = c["expected"] as Map<*, *>
            // compare as JSON so numbers, maps and lists are checked the way JS sees them
            assertEquals(
                Json.stringify(mapOf("value" to expected["value"], "variation" to expected["variation"], "reason" to expected["reason"])),
                Json.stringify(mapOf("value" to r.value, "variation" to r.variation, "reason" to r.reason.toMap())),
            )
        }
    }
}
