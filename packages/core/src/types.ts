/** A value a flag can serve. */
export type FlagValue = boolean | string | number | null | { [k: string]: unknown } | unknown[];

export type FlagKind = "boolean" | "string" | "number" | "json";

export interface Variation {
  /** Stable key, e.g. "on", "off", "control", "treatment-a". */
  key: string;
  value: FlagValue;
  description?: string;
}

/**
 * The thing being evaluated: a user, device, account, request…
 * `key` is required and is what percentage rollouts bucket on by default.
 */
export interface EvalContext {
  key: string;
  kind?: string;
  [attribute: string]: unknown;
}

export type Operator =
  | "in"
  | "notIn"
  | "contains"
  | "startsWith"
  | "endsWith"
  | "matches"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "semverEq"
  | "semverLt"
  | "semverGt"
  | "exists";

export interface Clause {
  attribute: string;
  op: Operator;
  values: unknown[];
  negate?: boolean;
}

export interface WeightedVariation {
  variation: string;
  /** Weight in basis points-ish units; any positive numbers, normalised at eval time. */
  weight: number;
}

/** What to serve: a fixed variation, or a percentage split. */
export type Serve =
  | { variation: string }
  | { rollout: WeightedVariation[]; bucketBy?: string; seed?: string };

export interface Rule {
  id: string;
  description?: string;
  /** All clauses must match (AND). Use multiple rules for OR. */
  clauses: Clause[];
  serve: Serve;
}

/** Per-environment targeting for one flag. */
export interface FlagConfig {
  enabled: boolean;
  /** Variation served when the flag is disabled. */
  offVariation: string;
  /** Individual targets: variation key -> list of context keys. */
  targets?: Record<string, string[]>;
  rules?: Rule[];
  /** Served when no target or rule matches. */
  fallthrough: Serve;
  /** Bumped on each change; SDKs use it to detect staleness. */
  version?: number;
}

export interface FlagDefinition {
  key: string;
  kind: FlagKind;
  variations: Variation[];
  /** Salt for hashing so different flags bucket independently. Defaults to key. */
  salt?: string;
}

/** A flag plus its config for one environment — the unit SDKs receive. */
export interface FlagSnapshot extends FlagDefinition {
  config: FlagConfig;
}

export type EvalReasonKind =
  | "OFF"
  | "TARGET_MATCH"
  | "RULE_MATCH"
  | "FALLTHROUGH"
  | "ERROR";

export interface EvalReason {
  kind: EvalReasonKind;
  ruleId?: string;
  /** True when the result came from a percentage rollout (eligible for experiments). */
  inRollout?: boolean;
  errorKind?: "FLAG_NOT_FOUND" | "MALFORMED_FLAG" | "WRONG_TYPE";
}

export interface EvalResult<T = FlagValue> {
  flagKey: string;
  value: T;
  variation: string | null;
  reason: EvalReason;
  version?: number;
}
