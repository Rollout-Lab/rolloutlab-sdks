---
name: rolloutlab-experiments
description: "Design, run and read A/B/n and multivariate experiments with Rollout Lab. Use when the user wants to A/B test something, compare variants, measure the impact of a change on a metric, or asks how an experiment is doing."
---

# Running experiments

## Design
- Ask (or infer) one **primary metric** — an event the app sends with `track()` (`signup`,
  `purchase`, `activated`). If the app doesn't send it yet, add the `track` call where the
  conversion happens.
- Write the hypothesis as "Changing X will increase Y because Z."
- Variations: first is control. Keep to 2–4; each extra arm needs more traffic.
- Split by user (`key`) by default. Use `bucketBy: "accountId"` for B2B so whole teams see the
  same thing.

## Launch
1. `create_flag` with `variations` (multivariate) or a boolean flag (control = `off`).
2. Wrap the code paths and add `track(metric)` at the conversion point.
3. `create_experiment` with `weights` (e.g. `{"control": 50, "treatment": 50}`) and
   `start: true`. In a protected environment the split becomes a change request — tell the user.

## Read results
`get_experiment_results` returns per-variation exposures, conversions, rate, lift, p-value,
chance to beat control, a sample-ratio-mismatch check and a `summary` sentence.

- If `srmDetected` is true, **stop**: the split is broken (caching, redirects, bots, SDK misuse).
  Don't report a winner; help find the cause.
- Don't call a winner on `chanceToBeatControl` alone or before the planned sample size; say
  "leading" instead. Avoid peeking-driven decisions — recommend a run time up front
  (at least one full week to cover weekday effects).
- When there's a significant winner: recommend `set_rollout` to that variation at 100%, then
  `start_or_stop_experiment` → stop, and later clean up with the rolloutlab-cleanup skill.

Report in plain language first (the `summary`), then the table.
