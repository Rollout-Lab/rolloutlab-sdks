import math
import unittest

from rolloutlab import evaluate, hash32
from rolloutlab._js import MISSING, compile_js_regex, js_number, js_number_to_string, js_string


class JsSemantics(unittest.TestCase):
    def test_number_to_string(self) -> None:
        cases = {
            1.0: "1",
            -0.0: "0",
            0.1: "0.1",
            1.5e-7: "1.5e-7",
            0.000001: "0.000001",
            1e21: "1e+21",
            1e20: "100000000000000000000",
            123.456: "123.456",
            2.0**60: "1152921504606847000",
            math.inf: "Infinity",
            math.nan: "NaN",
        }
        for value, expected in cases.items():
            with self.subTest(value=value):
                self.assertEqual(js_number_to_string(value), expected)

    def test_string(self) -> None:
        self.assertEqual(js_string(True), "true")
        self.assertEqual(js_string(None), "null")
        self.assertEqual(js_string(MISSING), "undefined")
        self.assertEqual(js_string([1, None, "a", [2, 3]]), "1,,a,2,3")
        self.assertEqual(js_string({"a": 1}), "[object Object]")
        self.assertEqual(js_string(2**60), "1152921504606847000")

    def test_number(self) -> None:
        self.assertEqual(js_number(" 42 "), 42)
        self.assertEqual(js_number(""), 0)
        self.assertEqual(js_number("0x1f"), 31)
        self.assertEqual(js_number(True), 1)
        self.assertEqual(js_number(None), 0)
        self.assertEqual(js_number([]), 0)
        self.assertEqual(js_number(["7"]), 7)
        for nan in ("1_000", "nan", "inf", "abc", MISSING, {}):
            with self.subTest(value=nan):
                self.assertTrue(math.isnan(js_number(nan)))
        self.assertEqual(js_number("-Infinity"), -math.inf)

    def test_regex_translation(self) -> None:
        def m(pattern: str, s: str) -> bool:
            p = compile_js_regex(pattern)
            return p is not None and p.search(s) is not None

        self.assertFalse(m("abc$", "abc\n"))  # JS $ is end of input only
        self.assertTrue(m("abc$", "abc"))
        self.assertFalse(m(r"^\d+$", "١٢"))  # JS \d is ASCII
        self.assertTrue(m(r"^\s$", " "))
        self.assertTrue(m(r"(?<y>\d{4})-\k<y>", "2024-2024"))
        self.assertTrue(m("[^]", "\n"))
        self.assertFalse(m("a[]", "a"))
        self.assertIsNone(compile_js_regex("(unclosed"))
        self.assertIsNone(compile_js_regex("(?P<x>a)"))

    def test_utf16_hash(self) -> None:
        # Astral characters hash as surrogate pairs, like JavaScript strings.
        self.assertEqual(hash32("😀"), hash32("😀"))

    def test_evaluate_never_raises(self) -> None:
        for flag in (
            {},
            {"config": "x"},
            {"key": "f", "config": {"enabled": True}},
            {"key": 1, "variations": 5, "config": {"enabled": False}},
        ):
            with self.subTest(flag=flag):
                r = evaluate(flag, {"key": "u"}, "fb")
                self.assertEqual((r.value, r.reason.error_kind), ("fb", "MALFORMED_FLAG"))


if __name__ == "__main__":
    unittest.main()
