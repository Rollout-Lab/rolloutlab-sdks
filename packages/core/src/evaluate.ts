import { bucket } from "./hash.js";
import type {
  Clause,
  EvalContext,
  EvalReason,
  EvalResult,
  FlagSnapshot,
  FlagValue,
  Serve,
} from "./types.js";

function attr(ctx: EvalContext, path: string): unknown {
  if (path in ctx) return ctx[path];
  // dotted paths: "account.plan"
  let cur: unknown = ctx;
  for (const part of path.split(".")) {
    if (cur && typeof cur === "object" && part in (cur as object)) {
      cur = (cur as Record<string, unknown>)[part];
    } else return undefined;
  }
  return cur;
}

function parseSemver(v: unknown): [number, number, number] | null {
  if (typeof v !== "string") return null;
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

function cmpSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function matchOne(op: Clause["op"], actual: unknown, expected: unknown): boolean {
  switch (op) {
    case "in":
      return actual === expected || String(actual) === String(expected);
    case "notIn":
      return !(actual === expected || String(actual) === String(expected));
    case "contains":
      return typeof actual === "string" && actual.includes(String(expected));
    case "startsWith":
      return typeof actual === "string" && actual.startsWith(String(expected));
    case "endsWith":
      return typeof actual === "string" && actual.endsWith(String(expected));
    case "matches":
      try {
        return typeof actual === "string" && new RegExp(String(expected)).test(actual);
      } catch {
        return false;
      }
    case "lt":
      return Number(actual) < Number(expected);
    case "lte":
      return Number(actual) <= Number(expected);
    case "gt":
      return Number(actual) > Number(expected);
    case "gte":
      return Number(actual) >= Number(expected);
    case "semverEq":
    case "semverLt":
    case "semverGt": {
      const a = parseSemver(actual);
      const b = parseSemver(expected);
      if (!a || !b) return false;
      const c = cmpSemver(a, b);
      return op === "semverEq" ? c === 0 : op === "semverLt" ? c < 0 : c > 0;
    }
    case "exists":
      return actual !== undefined && actual !== null;
  }
}

export function clauseMatches(clause: Clause, ctx: EvalContext): boolean {
  const actual = attr(ctx, clause.attribute);
  let result: boolean;
  if (clause.op === "exists") {
    result = matchOne("exists", actual, null);
  } else if (actual === undefined) {
    result = clause.op === "notIn";
  } else if (clause.op === "notIn") {
    const values = Array.isArray(actual) ? actual : [actual];
    result = values.every((a) => clause.values.every((v) => matchOne("notIn", a, v)));
  } else {
    // arrays in context match if any element matches any value
    const values = Array.isArray(actual) ? actual : [actual];
    result = values.some((a) => clause.values.some((v) => matchOne(clause.op, a, v)));
  }
  return clause.negate ? !result : result;
}

function resolveServe(
  serve: Serve,
  flag: FlagSnapshot,
  ctx: EvalContext,
): { variation: string | null; inRollout: boolean } {
  if ("variation" in serve) return { variation: serve.variation, inRollout: false };
  const total = serve.rollout.reduce((s, w) => s + Math.max(0, w.weight), 0);
  if (total <= 0) return { variation: null, inRollout: false };
  const by = serve.bucketBy ?? "key";
  const bv = attr(ctx, by);
  const bucketValue = bv === undefined || bv === null ? ctx.key : String(bv);
  const seed = serve.seed ?? flag.salt ?? flag.key;
  const b = bucket(seed, bucketValue) * total;
  let acc = 0;
  for (const w of serve.rollout) {
    acc += Math.max(0, w.weight);
    if (b < acc) return { variation: w.variation, inRollout: true };
  }
  return { variation: serve.rollout[serve.rollout.length - 1]!.variation, inRollout: true };
}

function result(
  flag: FlagSnapshot,
  variationKey: string | null,
  reason: EvalReason,
  fallback: FlagValue,
): EvalResult {
  const v = flag.variations.find((x) => x.key === variationKey);
  if (!v) {
    return {
      flagKey: flag.key,
      value: fallback,
      variation: null,
      reason: { kind: "ERROR", errorKind: "MALFORMED_FLAG" },
      version: flag.config.version,
    };
  }
  return { flagKey: flag.key, value: v.value, variation: v.key, reason, version: flag.config.version };
}

/**
 * Evaluate one flag for one context. Pure and synchronous: safe to run on the
 * server, in the browser, at the edge, or inside an agent's sandbox.
 */
export function evaluate(
  flag: FlagSnapshot | undefined,
  ctx: EvalContext,
  fallback: FlagValue = null,
): EvalResult {
  if (!flag) {
    return {
      flagKey: "",
      value: fallback,
      variation: null,
      reason: { kind: "ERROR", errorKind: "FLAG_NOT_FOUND" },
    };
  }
  const cfg = flag.config;
  if (!cfg.enabled) return result(flag, cfg.offVariation, { kind: "OFF" }, fallback);

  for (const [variation, keys] of Object.entries(cfg.targets ?? {})) {
    if (keys.includes(ctx.key)) return result(flag, variation, { kind: "TARGET_MATCH" }, fallback);
  }

  for (const rule of cfg.rules ?? []) {
    if (rule.clauses.every((c) => clauseMatches(c, ctx))) {
      const { variation, inRollout } = resolveServe(rule.serve, flag, ctx);
      return result(flag, variation, { kind: "RULE_MATCH", ruleId: rule.id, inRollout }, fallback);
    }
  }

  const { variation, inRollout } = resolveServe(cfg.fallthrough, flag, ctx);
  return result(flag, variation, { kind: "FALLTHROUGH", inRollout }, fallback);
}

/** Evaluate every flag in a snapshot. Used by the client-side evaluate endpoint. */
export function evaluateAll(
  flags: FlagSnapshot[],
  ctx: EvalContext,
): Record<string, EvalResult> {
  const out: Record<string, EvalResult> = {};
  for (const f of flags) out[f.key] = evaluate(f, ctx);
  return out;
}

/** Validate a flag+config is internally consistent. Returns human/agent-readable problems. */
export function validateFlag(flag: FlagSnapshot): string[] {
  const problems: string[] = [];
  const keys = new Set(flag.variations.map((v) => v.key));
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(flag.key)) {
    problems.push(`flag key "${flag.key}" must be lowercase letters, digits, ".", "_" or "-" (max 100 chars)`);
  }
  if (flag.variations.length < 2) problems.push("a flag needs at least two variations");
  if (keys.size !== flag.variations.length) problems.push("variation keys must be unique");
  for (const v of flag.variations) {
    const t = v.value === null ? "null" : Array.isArray(v.value) ? "json" : typeof v.value === "object" ? "json" : typeof v.value;
    if (t !== flag.kind && !(flag.kind === "json")) {
      problems.push(`variation "${v.key}" has a ${t} value but the flag kind is ${flag.kind}`);
    }
  }
  const checkServe = (s: Serve, where: string) => {
    if ("variation" in s) {
      if (!keys.has(s.variation)) problems.push(`${where} serves unknown variation "${s.variation}"`);
    } else {
      if (s.rollout.length === 0) problems.push(`${where} rollout is empty`);
      for (const w of s.rollout) {
        if (!keys.has(w.variation)) problems.push(`${where} rollout references unknown variation "${w.variation}"`);
        if (!(w.weight >= 0)) problems.push(`${where} rollout weight for "${w.variation}" must be >= 0`);
      }
      if (s.rollout.reduce((a, w) => a + w.weight, 0) <= 0) problems.push(`${where} rollout weights sum to 0`);
    }
  };
  if (!keys.has(flag.config.offVariation)) problems.push(`offVariation "${flag.config.offVariation}" is not a variation`);
  checkServe(flag.config.fallthrough, "fallthrough");
  for (const r of flag.config.rules ?? []) checkServe(r.serve, `rule "${r.id}"`);
  for (const v of Object.keys(flag.config.targets ?? {})) {
    if (!keys.has(v)) problems.push(`targets reference unknown variation "${v}"`);
  }
  return problems;
}
