---
name: rollout
description: "Roll a Rollout Lab flag out to a percentage of users in one environment. Use when the user says roll out, ramp, go to N percent, or turn a flag on for everyone in an environment."
argument-hint: "<flag> <environment> <percent> [reason]"
---

# Roll out a flag

Input: `$ARGUMENTS`, for example `checkout.one-page production 10 first canary`.
Missing environment: use `development`. Missing percent: ask. Missing reason: write a short one
("Ramp to 10%") and say so.

1. Use `project` from `.rolloutlab.json` (or the connect skill).
2. Call `get_agent_policy` once per session. If the step is bigger than its max rollout step for that
   environment, say so and propose smaller steps.
3. Call `get_flag` and show the current state in that environment in one line (on/off, current %).
4. Call `set_rollout` with `environment`, `percentage` and `reason`. For multivariate flags pass
   `weights` or `variation` instead.
5. Answer:
   - Applied: "checkout.one-page is at 10% in production." plus the `dashboardUrl`.
   - `pending_approval`: "Change request cr_… is waiting for approval: approve it in the dashboard or
     run `npx rolloutlab approve cr_…`." Don't retry or work around it.
   - `403 agent_policy` or `429 agent_daily_cap`: say the org's settings don't allow it. Don't retry.

Suggested ladder for production: 1% → 10% → 50% → 100%. Check errors and key metrics between steps.
