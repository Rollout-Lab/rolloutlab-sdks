package dev.rolloutlab.android

import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class JsTest {
    @Test
    fun `numbers print like JavaScript`() {
        val cases = mapOf(
            0.0 to "0", -0.0 to "0", 1.0 to "1", -1.5 to "-1.5", 0.1 to "0.1", 0.1 + 0.2 to "0.30000000000000004",
            100.0 to "100", 1e21 to "1e+21", 1e20 to "100000000000000000000", 123456789012345680000.0 to "123456789012345680000",
            1.5e-7 to "1.5e-7", 1e-6 to "0.000001", 0.000123 to "0.000123", 2.0e-7 to "2e-7", 1.7976931348623157e308 to "1.7976931348623157e+308",
            5e-324 to "5e-324", 1152921504606846976.0 to "1152921504606847000", 9007199254740991.0 to "9007199254740991",
            Double.NaN to "NaN", Double.POSITIVE_INFINITY to "Infinity", Double.NEGATIVE_INFINITY to "-Infinity", 49.0 to "49",
        )
        for ((d, s) in cases) assertEquals(s, Js.numberToString(d), "for $d")
    }

    @Test
    fun `String() and Number() coercions`() {
        assertEquals("1,2,", Js.string(listOf(1.0, 2.0, null)))
        assertEquals("[object Object]", Js.string(mapOf("a" to 1)))
        assertEquals("true", Js.string(true))
        assertEquals(0.0, Js.number(""))
        assertEquals(0.0, Js.number(null))
        assertEquals(255.0, Js.number("0xff"))
        assertEquals(12.0, Js.number(" 12 "))
        assertTrue(Js.number("12px").isNaN())
        assertTrue(Js.number(Js.Undefined).isNaN())
        assertEquals(3.0, Js.number(listOf(3.0)))
    }

    @Test
    fun `json round trip`() {
        val text = """{"a":[1,2.5,-3e-7,true,null,"x\"y\\z\n\u00e9😀"],"b":{}}"""
        val v = Json.parse(text)
        assertEquals("""{"a":[1,2.5,-3e-7,true,null,"x\"y\\z\né😀"],"b":{}}""", Json.stringify(v))
        assertEquals("\"\\ud800\"", Json.stringify("\ud800"))
    }
}
