import type { FlagSnapshot, FlagValue, Serve, Variation } from "./types.js";

/** A boolean flag with "on"/"off" variations: disabled by default, serves "on" once enabled. */
export function booleanFlag(key: string, config: Partial<FlagSnapshot["config"]> = {}): FlagSnapshot {
  return {
    key,
    kind: "boolean",
    variations: [
      { key: "off", value: false },
      { key: "on", value: true },
    ],
    config: { enabled: false, offVariation: "off", fallthrough: { variation: "on" }, ...config },
  };
}

/** A multivariate flag; the first variation is treated as control / off. */
export function multivariateFlag(
  key: string,
  variations: Record<string, FlagValue>,
  config: Partial<FlagSnapshot["config"]> = {},
): FlagSnapshot {
  const vs: Variation[] = Object.entries(variations).map(([k, value]) => ({ key: k, value }));
  const first = vs[0]?.key ?? "control";
  const sample = vs[0]?.value;
  const kind = typeof sample === "boolean" ? "boolean" : typeof sample === "number" ? "number" : typeof sample === "string" ? "string" : "json";
  return {
    key,
    kind,
    variations: vs,
    config: { enabled: false, offVariation: first, fallthrough: { variation: first }, ...config },
  };
}

/**
 * Percentage rollout helper. percentRollout(10) → 10% "on", 90% "off".
 * percentRollout({ control: 50, a: 25, b: 25 }) → weighted multivariate split.
 */
export function percentRollout(
  pctOrWeights: number | Record<string, number>,
  onKey = "on",
  offKey = "off",
): Serve {
  if (typeof pctOrWeights === "number") {
    const p = Math.min(100, Math.max(0, pctOrWeights));
    return {
      rollout: [
        { variation: onKey, weight: Math.round(p * 1000) },
        { variation: offKey, weight: Math.round((100 - p) * 1000) },
      ],
    };
  }
  return {
    rollout: Object.entries(pctOrWeights).map(([variation, w]) => ({ variation, weight: Math.round(w * 1000) })),
  };
}
