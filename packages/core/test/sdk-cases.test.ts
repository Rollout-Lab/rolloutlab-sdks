import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildSdkCases } from "./sdk-cases.js";

/** Checked-in copy that the Dart SDK's tests read. Other SDKs will read the same cases (ROL-36). */
const FILE = fileURLToPath(new URL("../../dart/test/fixtures/sdk_cases.json", import.meta.url));

describe("cross-language SDK cases", () => {
  it("checked-in JSON matches what core produces", () => {
    const json = JSON.stringify(buildSdkCases(), null, 2) + "\n";
    if (process.env.UPDATE_SDK_CASES) writeFileSync(FILE, json);
    expect(existsSync(FILE), `${FILE} is missing; run UPDATE_SDK_CASES=1 npx vitest run packages/core/test/sdk-cases.test.ts`).toBe(true);
    expect(readFileSync(FILE, "utf8"), "SDK cases drifted from core; regenerate with UPDATE_SDK_CASES=1").toBe(json);
  });
});
