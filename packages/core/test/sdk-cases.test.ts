import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildSdkCases } from "./sdk-cases.js";

/** Checked-in copies that each SDK's tests read (ROL-36). Every package ships its own copy so it builds on its own. */
const FILES = [
  "../../dart/test/fixtures/sdk_cases.json",
  "../../rolloutlab-swift/Tests/RolloutLabTests/Fixtures/sdk_cases.json",
  "../../php/tests/fixtures/sdk_cases.json",
].map((f) => fileURLToPath(new URL(f, import.meta.url)));

describe("cross-language SDK cases", () => {
  it.each(FILES)("checked-in JSON matches what core produces: %s", (file) => {
    const json = JSON.stringify(buildSdkCases(), null, 2) + "\n";
    if (process.env.UPDATE_SDK_CASES) writeFileSync(file, json);
    expect(existsSync(file), `${file} is missing; run UPDATE_SDK_CASES=1 npx vitest run packages/core/test/sdk-cases.test.ts`).toBe(true);
    expect(readFileSync(file, "utf8"), "SDK cases drifted from core; regenerate with UPDATE_SDK_CASES=1").toBe(json);
  });
});
