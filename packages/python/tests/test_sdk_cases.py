"""Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts)."""

import json
import os
import unittest
from pathlib import Path

from rolloutlab import bucket, evaluate, hash32


def _cases_path() -> Path:
    env = os.environ.get("ROLLOUTLAB_SDK_CASES")
    if env:
        return Path(env)
    # The suite is checked in next to the Dart SDK, in this repo and in rolloutlab-sdks.
    return Path(__file__).resolve().parents[2] / "dart" / "test" / "fixtures" / "sdk_cases.json"


CASES = json.loads(_cases_path().read_text(encoding="utf-8"))


class SdkCases(unittest.TestCase):
    def test_suite_version(self) -> None:
        self.assertEqual(CASES["version"], 1)

    def test_hash32(self) -> None:
        for c in CASES["hash"]:
            with self.subTest(input=c["input"][:40]):
                self.assertEqual(hash32(c["input"]), c["hash32"])

    def test_bucket(self) -> None:
        for c in CASES["bucket"]:
            with self.subTest(seed=c["seed"], value=c["value"]):
                self.assertEqual(bucket(c["seed"], c["value"]), c["bucket"])

    def test_evaluate(self) -> None:
        self.assertGreater(len(CASES["evaluations"]), 100)
        for c in CASES["evaluations"]:
            with self.subTest(c["name"]):
                r = evaluate(c["flag"], c["context"], c["fallback"])
                got = {"value": r.value, "variation": r.variation, "reason": r.reason.to_dict()}
                self.assertEqual(json.dumps(got, sort_keys=True), json.dumps(c["expected"], sort_keys=True))


if __name__ == "__main__":
    unittest.main()
