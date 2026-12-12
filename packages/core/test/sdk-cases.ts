/**
 * Cross-language SDK test cases, generated from this package's own evaluate() and hash32().
 * Every non-JS SDK runs these to prove it gives the same answer as @rolloutlab/core.
 * sdk-cases.test.ts fails if the checked-in JSON drifts from what core produces.
 * Regenerate with: UPDATE_SDK_CASES=1 npx vitest run packages/core/test/sdk-cases.test.ts
 *
 * This is the seed of the shared suite in ROL-36; it lives next to the first consumer (Dart) for now.
 */
import { bucket, evaluate, hash32 } from "../src/index.js";
import type { Clause, EvalContext, FlagSnapshot, FlagValue, Serve } from "../src/index.js";

export const SDK_CASES_VERSION = 1;

interface Case {
  name: string;
  flag: unknown;
  context: EvalContext;
  fallback: FlagValue;
}

const BOOL = [
  { key: "off", value: false },
  { key: "on", value: true },
];

function flag(key: string, config: Partial<FlagSnapshot["config"]>, extra: Partial<FlagSnapshot> = {}): FlagSnapshot {
  return {
    key,
    kind: "boolean",
    variations: BOOL,
    ...extra,
    config: { enabled: true, offVariation: "off", fallthrough: { variation: "off" }, version: 1, ...config },
  };
}

/** A flag with one rule that serves "on" when the clause matches, else "off". */
function ruleFlag(clause: Clause): FlagSnapshot {
  return flag("op-test", { rules: [{ id: "r1", clauses: [clause], serve: { variation: "on" } }] });
}

const HASH_INPUTS = [
  "", "a", "abc", "user-1", "flag:user-1", "checkout.one-page:user-8812", "seed:42",
  "é", "café", "über", "Ünïcödé", "中文", "日本語のキー", "한국어", "😀", "a😀b", "👍🏽", "𝄞",
  "\u0000", "￿", "line\nbreak", "x".repeat(300),
];

const ROLLOUT: Serve = {
  rollout: [
    { variation: "control", weight: 3333 },
    { variation: "a", weight: 3333 },
    { variation: "b", weight: 3334 },
  ],
};

const MV = [
  { key: "control", value: "control" },
  { key: "a", value: "treatment-a" },
  { key: "b", value: "treatment-b" },
];

function buildEvalCases(): Case[] {
  const cases: Case[] = [];
  const add = (name: string, f: unknown, context: EvalContext, fallback: FlagValue = false) =>
    cases.push({ name, flag: f, context, fallback });

  // ---- flag-level behaviour ----
  add("missing flag", null, { key: "u1" });
  add("disabled flag serves offVariation", flag("f", { enabled: false, fallthrough: { variation: "on" } }), { key: "u1" });
  add("enabled flag falls through", flag("f", { fallthrough: { variation: "on" } }), { key: "u1" });
  add("target match", flag("f", { targets: { on: ["vip", "u2"] } }), { key: "u2" });
  add("target miss falls through", flag("f", { targets: { on: ["vip"] } }), { key: "u3" });
  add("targets beat rules", flag("f", {
    targets: { off: ["vip"] },
    rules: [{ id: "all", clauses: [{ attribute: "key", op: "exists", values: [] }], serve: { variation: "on" } }],
  }), { key: "vip" });
  add("first target variation wins", flag("f", { targets: { on: ["dup"], off: ["dup"] } }), { key: "dup" });
  add("integer-like target keys are visited first (JS object order)", {
    key: "f", kind: "number",
    variations: [{ key: "x", value: 0 }, { key: "2", value: 2 }, { key: "1", value: 1 }],
    config: { enabled: true, offVariation: "x", targets: { x: ["k"], "2": ["k"], "1": ["k"] }, fallthrough: { variation: "x" } },
  }, { key: "k" }, 0);
  add("rule order: first matching rule wins", flag("f", {
    rules: [
      { id: "first", clauses: [{ attribute: "plan", op: "in", values: ["pro"] }], serve: { variation: "on" } },
      { id: "second", clauses: [{ attribute: "plan", op: "in", values: ["pro"] }], serve: { variation: "off" } },
    ],
  }), { key: "u1", plan: "pro" });
  add("rule: all clauses must match (one fails)", flag("f", {
    rules: [{ id: "and", clauses: [
      { attribute: "plan", op: "in", values: ["pro"] },
      { attribute: "country", op: "in", values: ["DE"] },
    ], serve: { variation: "on" } }],
  }), { key: "u1", plan: "pro", country: "US" });
  add("rule: all clauses match", flag("f", {
    rules: [{ id: "and", clauses: [
      { attribute: "plan", op: "in", values: ["pro"] },
      { attribute: "country", op: "in", values: ["DE"] },
    ], serve: { variation: "on" } }],
  }), { key: "u1", plan: "pro", country: "DE" });
  add("rule with no clauses matches everyone", flag("f", { rules: [{ id: "empty", clauses: [], serve: { variation: "on" } }] }), { key: "u1" });
  add("malformed: unknown offVariation", flag("f", { enabled: false, offVariation: "nope" }), { key: "u1" });
  add("malformed: unknown fallthrough variation", flag("f", { fallthrough: { variation: "nope" } }), { key: "u1" });
  add("malformed: unknown target variation", flag("f", { targets: { nope: ["u1"] } }), { key: "u1" });
  add("malformed: rollout weights sum to zero", flag("f", { fallthrough: { rollout: [{ variation: "on", weight: 0 }] } }), { key: "u1" });
  add("malformed: negative weights only", flag("f", { fallthrough: { rollout: [{ variation: "on", weight: -5 }, { variation: "off", weight: -1 }] } }), { key: "u1" });
  add("fallback is returned for malformed flags", flag("f", { fallthrough: { variation: "nope" } }), { key: "u1" }, "fb");
  add("json value", {
    key: "cfg", kind: "json",
    variations: [{ key: "small", value: { limit: 10, tags: ["a"] } }, { key: "big", value: { limit: 100, nested: { deep: true } } }],
    config: { enabled: true, offVariation: "small", fallthrough: { variation: "big" } },
  }, { key: "u1" }, {});
  add("number value", {
    key: "n", kind: "number",
    variations: [{ key: "low", value: 1.5 }, { key: "high", value: 42 }],
    config: { enabled: true, offVariation: "low", fallthrough: { variation: "high" }, version: 7 },
  }, { key: "u1" }, 0);
  add("null value variation", {
    key: "n", kind: "json",
    variations: [{ key: "none", value: null }, { key: "some", value: [1, 2] }],
    config: { enabled: true, offVariation: "none", fallthrough: { variation: "none" } },
  }, { key: "u1" }, null);

  // ---- operators ----
  const op = (name: string, clause: Clause, ctxs: EvalContext[]) => {
    ctxs.forEach((c, i) => add(`op ${name} #${i + 1}`, ruleFlag(clause), c));
  };
  op("in string", { attribute: "plan", op: "in", values: ["pro", "team"] }, [
    { key: "u", plan: "pro" }, { key: "u", plan: "free" }, { key: "u" }, { key: "u", plan: null },
  ]);
  op("in coerces numbers and strings", { attribute: "age", op: "in", values: ["30", 40] }, [
    { key: "u", age: 30 }, { key: "u", age: "40" }, { key: "u", age: 30.0 }, { key: "u", age: 31 }, { key: "u", age: true },
  ]);
  op("in booleans", { attribute: "beta", op: "in", values: [true] }, [
    { key: "u", beta: true }, { key: "u", beta: "true" }, { key: "u", beta: false },
  ]);
  op("in null matches 'null'", { attribute: "x", op: "in", values: ["null"] }, [{ key: "u", x: null }, { key: "u" }]);
  op("in on key", { attribute: "key", op: "in", values: ["u-1"] }, [{ key: "u-1" }, { key: "u-2" }]);
  op("notIn", { attribute: "country", op: "notIn", values: ["US", "CA"] }, [
    { key: "u", country: "DE" }, { key: "u", country: "US" }, { key: "u" }, { key: "u", country: null },
  ]);
  op("notIn with arrays needs every element out", { attribute: "groups", op: "notIn", values: ["admin"] }, [
    { key: "u", groups: ["a", "b"] }, { key: "u", groups: ["a", "admin"] }, { key: "u", groups: [] },
  ]);
  op("notIn with empty values", { attribute: "x", op: "notIn", values: [] }, [{ key: "u", x: "a" }]);
  op("contains", { attribute: "email", op: "contains", values: ["@acme."] }, [
    { key: "u", email: "a@acme.com" }, { key: "u", email: "a@other.com" }, { key: "u", email: 5 },
  ]);
  op("contains with number value", { attribute: "s", op: "contains", values: [12] }, [{ key: "u", s: "a12b" }]);
  op("startsWith", { attribute: "email", op: "startsWith", values: ["admin"] }, [
    { key: "u", email: "admin@x.io" }, { key: "u", email: "user@x.io" },
  ]);
  op("endsWith", { attribute: "email", op: "endsWith", values: ["@company.com", "@corp.com"] }, [
    { key: "u", email: "me@corp.com" }, { key: "u", email: "me@gmail.com" }, { key: "u", email: ["x@gmail.com", "y@company.com"] },
  ]);
  op("endsWith non-ASCII", { attribute: "name", op: "endsWith", values: ["é"] }, [{ key: "u", name: "café" }, { key: "u", name: "cafe" }]);
  op("matches", { attribute: "email", op: "matches", values: ["^[a-z]+@(acme|corp)\\.com$"] }, [
    { key: "u", email: "bob@acme.com" }, { key: "u", email: "Bob@acme.com" }, { key: "u", email: "bob@acme.co" },
  ]);
  op("matches invalid regex", { attribute: "email", op: "matches", values: ["(unclosed"] }, [{ key: "u", email: "(unclosed" }]);
  op("matches is unanchored", { attribute: "path", op: "matches", values: ["beta"] }, [{ key: "u", path: "/app/beta/x" }]);
  op("lt", { attribute: "age", op: "lt", values: [18] }, [
    { key: "u", age: 17 }, { key: "u", age: 18 }, { key: "u", age: "17" }, { key: "u", age: "abc" }, { key: "u", age: null },
  ]);
  op("lte", { attribute: "age", op: "lte", values: ["18"] }, [{ key: "u", age: 18 }, { key: "u", age: 18.5 }]);
  op("gt", { attribute: "score", op: "gt", values: [0.5] }, [
    { key: "u", score: 0.51 }, { key: "u", score: 0.5 }, { key: "u", score: " 1e3 " }, { key: "u", score: "" }, { key: "u", score: true },
  ]);
  op("gt hex string", { attribute: "n", op: "gt", values: [15] }, [{ key: "u", n: "0x10" }, { key: "u", n: "0x0f" }]);
  op("gte", { attribute: "n", op: "gte", values: [10] }, [{ key: "u", n: 10 }, { key: "u", n: 9.999 }, { key: "u", n: [10] }]);
  op("semverEq", { attribute: "appVersion", op: "semverEq", values: ["4.2.0"] }, [
    { key: "u", appVersion: "4.2.0" }, { key: "u", appVersion: "v4.2" }, { key: "u", appVersion: "4.2.1" }, { key: "u", appVersion: "4.2.0-beta" },
  ]);
  op("semverLt", { attribute: "appVersion", op: "semverLt", values: ["v2.10.0"] }, [
    { key: "u", appVersion: "2.9.9" }, { key: "u", appVersion: "2.10" }, { key: "u", appVersion: "10.0.0" }, { key: "u", appVersion: "garbage" }, { key: "u", appVersion: 2 },
  ]);
  op("semverGt", { attribute: "appVersion", op: "semverGt", values: ["1"] }, [
    { key: "u", appVersion: "1.0.1" }, { key: "u", appVersion: " v1.0.0 " }, { key: "u", appVersion: "0.99" },
  ]);
  op("exists", { attribute: "email", op: "exists", values: [] }, [
    { key: "u", email: "x" }, { key: "u", email: "" }, { key: "u", email: null }, { key: "u" },
  ]);
  op("exists negated", { attribute: "email", op: "exists", values: [], negate: true }, [{ key: "u" }, { key: "u", email: "x" }]);
  op("in negated", { attribute: "plan", op: "in", values: ["free"], negate: true }, [
    { key: "u", plan: "pro" }, { key: "u", plan: "free" }, { key: "u" },
  ]);
  op("notIn negated", { attribute: "plan", op: "notIn", values: ["free"], negate: true }, [{ key: "u", plan: "free" }, { key: "u" }]);
  op("array attribute matches if any element matches", { attribute: "groups", op: "in", values: ["beta"] }, [
    { key: "u", groups: ["alpha", "beta"] }, { key: "u", groups: ["alpha"] }, { key: "u", groups: [] },
  ]);
  op("dotted path", { attribute: "account.plan", op: "in", values: ["enterprise"] }, [
    { key: "u", account: { plan: "enterprise" } }, { key: "u", account: { plan: "pro" } }, { key: "u", account: "enterprise" }, { key: "u" },
  ]);
  op("deep dotted path", { attribute: "a.b.c", op: "gte", values: [3] }, [{ key: "u", a: { b: { c: 3 } } }, { key: "u", a: { b: null } }]);
  op("literal dotted key beats nesting", { attribute: "account.plan", op: "in", values: ["flat"] }, [
    { key: "u", "account.plan": "flat", account: { plan: "nested" } },
  ]);
  op("dotted path into array index", { attribute: "tags.0", op: "in", values: ["first"] }, [{ key: "u", tags: ["first", "second"] }]);
  op("unknown operator never matches", { attribute: "plan", op: "bogus" as never, values: ["pro"] }, [{ key: "u", plan: "pro" }]);

  // ---- rollouts and bucketing ----
  const mv = (config: Partial<FlagSnapshot["config"]>, extra: Partial<FlagSnapshot> = {}) =>
    flag("exp.checkout", { offVariation: "control", fallthrough: ROLLOUT, ...config }, { kind: "string", variations: MV, ...extra });
  for (const key of ["user-1", "user-2", "user-3", "user-42", "üser-ñ", "用户-7", "😀-emoji", ""]) {
    add(`rollout by key: "${key}"`, mv({}), { key }, "fb");
  }
  for (let i = 0; i < 12; i++) add(`rollout spread #${i}`, mv({}), { key: `spread-${i * 7919}` }, "fb");
  add("rollout uses salt", mv({}, { salt: "custom-salt" }), { key: "user-1" }, "fb");
  add("rollout uses seed over salt", mv({ fallthrough: { ...ROLLOUT, seed: "s-1" } }, { salt: "custom-salt" }), { key: "user-1" }, "fb");
  add("rollout bucketBy attribute", mv({ fallthrough: { ...ROLLOUT, bucketBy: "accountId" } }), { key: "user-1", accountId: "acct-9" }, "fb");
  add("rollout bucketBy number attribute", mv({ fallthrough: { ...ROLLOUT, bucketBy: "orgId" } }), { key: "user-1", orgId: 1234 }, "fb");
  add("rollout bucketBy dotted attribute", mv({ fallthrough: { ...ROLLOUT, bucketBy: "account.id" } }), { key: "u", account: { id: "a-1" } }, "fb");
  add("rollout bucketBy missing falls back to key", mv({ fallthrough: { ...ROLLOUT, bucketBy: "accountId" } }), { key: "user-1" }, "fb");
  add("rollout bucketBy null falls back to key", mv({ fallthrough: { ...ROLLOUT, bucketBy: "accountId" } }), { key: "user-1", accountId: null }, "fb");
  add("rollout skips zero weights", mv({ fallthrough: { rollout: [{ variation: "a", weight: 0 }, { variation: "b", weight: 10 }] } }), { key: "user-1" }, "fb");
  add("rollout treats negative weights as zero", mv({ fallthrough: { rollout: [{ variation: "a", weight: -50 }, { variation: "b", weight: 1 }] } }), { key: "user-2" }, "fb");
  add("rollout 100% to one variation", mv({ fallthrough: { rollout: [{ variation: "control", weight: 0 }, { variation: "a", weight: 100 }] } }), { key: "user-3" }, "fb");
  add("rollout inside a rule", mv({
    fallthrough: { variation: "control" },
    rules: [{ id: "pro-split", clauses: [{ attribute: "plan", op: "in", values: ["pro"] }], serve: ROLLOUT }],
  }), { key: "user-9", plan: "pro" }, "fb");
  add("rollout with fractional weights", mv({ fallthrough: { rollout: [{ variation: "a", weight: 0.25 }, { variation: "b", weight: 0.75 }] } }), { key: "frac" }, "fb");

  return cases;
}

export function buildSdkCases() {
  const hash = HASH_INPUTS.map((input) => ({ input, hash32: hash32(input) }));
  const buckets: { seed: string; value: string; bucket: number }[] = [];
  for (const seed of ["flag", "checkout.one-page", "é-seed", ""]) {
    for (const value of ["user-1", "user-2", "café", "😀", "", "12345"]) buckets.push({ seed, value, bucket: bucket(seed, value) });
  }
  const evaluations = buildEvalCases().map((c) => {
    // round-trip through JSON so every SDK sees exactly the input core evaluated
    const flagJson = JSON.parse(JSON.stringify(c.flag));
    const context = JSON.parse(JSON.stringify(c.context));
    const r = evaluate(flagJson ?? undefined, context, c.fallback);
    return {
      name: c.name,
      flag: flagJson,
      context,
      fallback: c.fallback,
      expected: JSON.parse(JSON.stringify({ value: r.value, variation: r.variation, reason: r.reason })),
    };
  });
  return { version: SDK_CASES_VERSION, hash, bucket: buckets, evaluations };
}
