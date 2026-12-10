/**
 * Experiment statistics. Deliberately simple, transparent, frequentist +
 * a Bayesian-ish "chance to beat control" so both humans and agents get a
 * plain-language read on results.
 */

export interface VariantCounts {
  variation: string;
  /** Unique contexts exposed to this variation. */
  exposures: number;
  /** Unique exposed contexts that converted on the primary metric. */
  conversions: number;
}

export interface VariantResult extends VariantCounts {
  rate: number;
  /** Relative lift vs control, e.g. 0.12 = +12%. Null for the control row. */
  lift: number | null;
  /** Two-sided p-value of a two-proportion z-test vs control. */
  pValue: number | null;
  /** P(variant rate > control rate) under a normal approximation. */
  chanceToBeatControl: number | null;
  /** 95% CI on the absolute difference vs control. */
  diffCI95: [number, number] | null;
  significant: boolean;
}

export interface ExperimentAnalysis {
  control: string;
  variants: VariantResult[];
  /** Sample-ratio-mismatch p-value. < 0.001 means traffic split is broken — don't trust results. */
  srmPValue: number | null;
  srmDetected: boolean;
  winner: string | null;
  /** One-paragraph summary an agent can paste into a PR or Slack. */
  summary: string;
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 via erf). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Regularised upper incomplete gamma Q(a, x) — for chi-square p-values. */
function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  const lnGammaA = lnGamma(a);
  if (x < a + 1) {
    // series for P, return 1 - P
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 500; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-14) break;
    }
    return 1 - sum * Math.exp(-x + a * Math.log(x) - lnGammaA);
  }
  // continued fraction for Q (Lentz)
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return Math.exp(-x + a * Math.log(x) - lnGammaA) * h;
}

function lnGamma(z: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = c[0]!;
  for (let i = 1; i < g + 2; i++) x += c[i]! / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

export function chiSquarePValue(stat: number, dof: number): number {
  if (dof <= 0) return 1;
  return gammaQ(dof / 2, stat / 2);
}

/** Sample ratio mismatch: are observed exposures consistent with the configured weights? */
export function srmTest(observed: number[], expectedWeights: number[]): number | null {
  const n = observed.reduce((a, b) => a + b, 0);
  const wsum = expectedWeights.reduce((a, b) => a + b, 0);
  if (n === 0 || wsum <= 0 || observed.length < 2) return null;
  let stat = 0;
  for (let i = 0; i < observed.length; i++) {
    const e = (n * expectedWeights[i]!) / wsum;
    if (e > 0) stat += (observed[i]! - e) ** 2 / e;
  }
  return chiSquarePValue(stat, observed.length - 1);
}

export function analyzeExperiment(
  counts: VariantCounts[],
  opts: { control: string; expectedWeights?: Record<string, number>; alpha?: number; metricName?: string },
): ExperimentAnalysis {
  const alpha = opts.alpha ?? 0.05;
  const ctrl = counts.find((c) => c.variation === opts.control);
  const rate = (c: VariantCounts) => (c.exposures > 0 ? c.conversions / c.exposures : 0);

  const variants: VariantResult[] = counts.map((c) => {
    const r = rate(c);
    if (!ctrl || c.variation === opts.control || ctrl.exposures === 0 || c.exposures === 0) {
      return { ...c, rate: r, lift: null, pValue: null, chanceToBeatControl: null, diffCI95: null, significant: false };
    }
    const rc = rate(ctrl);
    const diff = r - rc;
    const pooled = (c.conversions + ctrl.conversions) / (c.exposures + ctrl.exposures);
    const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / c.exposures + 1 / ctrl.exposures));
    const seUnpooled = Math.sqrt((r * (1 - r)) / c.exposures + (rc * (1 - rc)) / ctrl.exposures);
    const z = sePooled > 0 ? diff / sePooled : 0;
    const pValue = sePooled > 0 ? 2 * (1 - normalCdf(Math.abs(z))) : 1;
    const ctb = seUnpooled > 0 ? normalCdf(diff / seUnpooled) : 0.5;
    const ci: [number, number] = [diff - 1.96 * seUnpooled, diff + 1.96 * seUnpooled];
    return {
      ...c,
      rate: r,
      lift: rc > 0 ? diff / rc : null,
      pValue,
      chanceToBeatControl: ctb,
      diffCI95: ci,
      significant: pValue < alpha,
    };
  });

  let srmPValue: number | null = null;
  if (opts.expectedWeights) {
    srmPValue = srmTest(
      counts.map((c) => c.exposures),
      counts.map((c) => opts.expectedWeights![c.variation] ?? 0),
    );
  }
  const srmDetected = srmPValue !== null && srmPValue < 0.001;

  const sigWinners = variants
    .filter((v) => v.significant && (v.lift ?? 0) > 0)
    .sort((a, b) => b.rate - a.rate);
  const winner = srmDetected ? null : sigWinners[0]?.variation ?? null;

  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const metric = opts.metricName ?? "the primary metric";
  const totalExposures = counts.reduce((a, c) => a + c.exposures, 0);
  let summary: string;
  if (totalExposures === 0) {
    summary = "No exposures yet. Make sure the SDK is evaluating this flag and sending exposure events.";
  } else if (srmDetected) {
    summary = `Sample ratio mismatch detected (p=${srmPValue!.toExponential(1)}): traffic is not splitting as configured, so these results can't be trusted. Check for caching, redirects or SDK bugs before reading results.`;
  } else if (winner) {
    const w = variants.find((v) => v.variation === winner)!;
    summary = `"${winner}" beats "${opts.control}" on ${metric}: ${pct(w.rate)} vs ${pct(rate(ctrl!))} (${w.lift !== null ? (w.lift >= 0 ? "+" : "") + pct(w.lift) : "n/a"} lift, p=${w.pValue!.toFixed(4)}, ${pct(w.chanceToBeatControl!)} chance to beat control). Safe to roll "${winner}" out to 100%.`;
  } else {
    const best = [...variants].filter((v) => v.chanceToBeatControl !== null).sort((a, b) => (b.chanceToBeatControl ?? 0) - (a.chanceToBeatControl ?? 0))[0];
    summary = best
      ? `No significant winner yet on ${metric} after ${totalExposures} exposures. Leading: "${best.variation}" with ${pct(best.chanceToBeatControl!)} chance to beat control (p=${best.pValue!.toFixed(3)}). Keep running or accept "${opts.control}".`
      : `Not enough data yet on ${metric} (${totalExposures} exposures).`;
  }

  return { control: opts.control, variants, srmPValue, srmDetected, winner, summary };
}
