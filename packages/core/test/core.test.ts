import { describe, expect, it } from "vitest";
import {
  analyzeExperiment,
  booleanFlag,
  bucket,
  evaluate,
  multivariateFlag,
  percentRollout,
  srmTest,
  validateFlag,
} from "../src/index.js";

describe("bucketing", () => {
  it("is deterministic and in [0,1)", () => {
    const a = bucket("flag", "user-1");
    expect(a).toBe(bucket("flag", "user-1"));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
  });

  it("is roughly uniform", () => {
    const n = 20000;
    const bins = new Array(10).fill(0);
    for (let i = 0; i < n; i++) bins[Math.floor(bucket("seed", `u${i}`) * 10)]++;
    for (const b of bins) expect(Math.abs(b - n / 10)).toBeLessThan(n / 10 * 0.08);
  });
});

describe("evaluate", () => {
  it("serves offVariation when disabled", () => {
    const f = booleanFlag("new-checkout");
    const r = evaluate(f, { key: "u1" });
    expect(r.value).toBe(false);
    expect(r.reason.kind).toBe("OFF");
  });

  it("individual targets win over rules", () => {
    const f = booleanFlag("beta", {
      enabled: true,
      targets: { on: ["vip"] },
      rules: [{ id: "r1", clauses: [{ attribute: "key", op: "in", values: ["vip"] }], serve: { variation: "off" } }],
    });
    expect(evaluate(f, { key: "vip" }).reason.kind).toBe("TARGET_MATCH");
    expect(evaluate(f, { key: "vip" }).value).toBe(true);
  });

  it("matches rules with operators and dotted attributes", () => {
    const f = booleanFlag("enterprise-ui", {
      enabled: true,
      fallthrough: { variation: "off" },
      rules: [
        {
          id: "ent",
          clauses: [
            { attribute: "account.plan", op: "in", values: ["enterprise"] },
            { attribute: "appVersion", op: "semverGt", values: ["2.3.0"] },
            { attribute: "email", op: "endsWith", values: ["@acme.com"] },
          ],
          serve: { variation: "on" },
        },
      ],
    });
    const yes = { key: "a", account: { plan: "enterprise" }, appVersion: "2.10.1", email: "x@acme.com" };
    expect(evaluate(f, yes).value).toBe(true);
    expect(evaluate(f, { ...yes, appVersion: "2.3.0" }).value).toBe(false);
    expect(evaluate(f, { ...yes, account: { plan: "free" } }).reason.kind).toBe("FALLTHROUGH");
  });

  it("notIn matches missing attributes", () => {
    const f = booleanFlag("x", {
      enabled: true,
      fallthrough: { variation: "off" },
      rules: [{ id: "r", clauses: [{ attribute: "country", op: "notIn", values: ["CN"] }], serve: { variation: "on" } }],
    });
    expect(evaluate(f, { key: "u" }).value).toBe(true);
    expect(evaluate(f, { key: "u", country: "CN" }).value).toBe(false);
  });

  it("percentage rollouts hit the configured split", () => {
    const f = booleanFlag("gradual", { enabled: true, fallthrough: percentRollout(20) });
    let on = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) if (evaluate(f, { key: `user-${i}` }).value === true) on++;
    expect(on / n).toBeGreaterThan(0.18);
    expect(on / n).toBeLessThan(0.22);
  });

  it("rollouts are sticky as the percentage grows", () => {
    const at10 = booleanFlag("sticky", { enabled: true, fallthrough: percentRollout(10) });
    const at50 = booleanFlag("sticky", { enabled: true, fallthrough: percentRollout(50) });
    // "on" is first in the rollout, so anyone on at 10% stays on at 50%
    for (let i = 0; i < 5000; i++) {
      const ctx = { key: `u${i}` };
      if (evaluate(at10, ctx).value === true) expect(evaluate(at50, ctx).value).toBe(true);
    }
  });

  it("multivariate split with bucketBy", () => {
    const f = multivariateFlag(
      "pricing-page",
      { control: "v1", a: "v2-annual-first", b: "v2-monthly-first" },
      { enabled: true, fallthrough: { ...percentRollout({ control: 34, a: 33, b: 33 }), bucketBy: "accountId" } },
    );
    const r1 = evaluate(f, { key: "u1", accountId: "acct-9" });
    const r2 = evaluate(f, { key: "u2", accountId: "acct-9" });
    expect(r1.variation).toBe(r2.variation); // same account → same variation
    expect(r1.reason.inRollout).toBe(true);
  });

  it("returns fallback for missing flags", () => {
    const r = evaluate(undefined, { key: "u" }, "default");
    expect(r.value).toBe("default");
    expect(r.reason.errorKind).toBe("FLAG_NOT_FOUND");
  });
});

it("enabled on/off flags serve on by default", () => {
  expect(evaluate(booleanFlag("plain", { enabled: true }), { key: "u" }).value).toBe(true);
});

describe("validateFlag", () => {
  it("catches unknown variations and bad keys", () => {
    const f = booleanFlag("Bad Key", { fallthrough: { variation: "nope" } });
    const problems = validateFlag(f);
    expect(problems.some((p) => p.includes("lowercase"))).toBe(true);
    expect(problems.some((p) => p.includes('"nope"'))).toBe(true);
  });

  it("passes a good flag", () => {
    expect(validateFlag(booleanFlag("good-flag", { enabled: true, fallthrough: percentRollout(5) }))).toEqual([]);
  });
});

describe("stats", () => {
  it("finds a clear winner", () => {
    const a = analyzeExperiment(
      [
        { variation: "control", exposures: 10000, conversions: 1000 },
        { variation: "treatment", exposures: 10000, conversions: 1150 },
      ],
      { control: "control", expectedWeights: { control: 50, treatment: 50 } },
    );
    expect(a.winner).toBe("treatment");
    const t = a.variants.find((v) => v.variation === "treatment")!;
    expect(t.lift).toBeCloseTo(0.15, 5);
    expect(t.pValue!).toBeLessThan(0.01);
    expect(t.chanceToBeatControl!).toBeGreaterThan(0.99);
    expect(a.summary).toContain("treatment");
  });

  it("does not call a winner on noise", () => {
    const a = analyzeExperiment(
      [
        { variation: "control", exposures: 500, conversions: 50 },
        { variation: "treatment", exposures: 500, conversions: 53 },
      ],
      { control: "control" },
    );
    expect(a.winner).toBeNull();
  });

  it("detects sample ratio mismatch", () => {
    expect(srmTest([5000, 5000], [50, 50])!).toBeGreaterThan(0.5);
    const p = srmTest([5000, 4500], [50, 50])!;
    expect(p).toBeLessThan(0.001);
    const a = analyzeExperiment(
      [
        { variation: "control", exposures: 5000, conversions: 500 },
        { variation: "treatment", exposures: 4500, conversions: 700 },
      ],
      { control: "control", expectedWeights: { control: 50, treatment: 50 } },
    );
    expect(a.srmDetected).toBe(true);
    expect(a.winner).toBeNull();
  });
});
