---
name: rolloutlab-flags
description: Ship a code change behind a Rollout Lab feature flag and roll it out safely. Use when the user asks to put something behind a flag, do a gradual or percentage rollout, add a kill switch, target a feature to specific users, or when a change is risky enough that it should be reversible without a deploy.
---

# Shipping behind a Rollout Lab flag

You have the `rolloutlab` MCP tools. Prefer them over raw HTTP. If they are missing, use
`npx rolloutlab --help` (same capabilities from the shell).

## 1. Check the connection
Call `whoami` once. If it fails with "Not logged in", ask the user to set `ROLLOUTLAB_TOKEN`
(an agent token from the dashboard) — never ask them to paste a token into the chat or a file.
If no project is set, call `list_projects` and ask which one, or run `npx rolloutlab init --project <key>`.

## 2. Create the flag
- Key: lowercase kebab-case, namespaced by area — `checkout.one-page`, `search.semantic-ranking`.
  Search first with `list_flags` (`query`) so you don't create a duplicate.
- `description`: one sentence a PM would understand — what changes for users.
- `temporary: true` for release flags; `false` for kill switches and long-lived config.
- Multivariate / remote config: pass `variations`; the first one is the control/off value.

## 3. Wrap the code
Keep the existing behaviour as the fallback path. Use the SDK already in the project; if none,
add `@rolloutlab/js` (TypeScript/JavaScript). Server code uses a server key and local evaluation;
browser/mobile code uses a client key.

```ts
import { createClient } from "@rolloutlab/js";
export const flags = createClient({ sdkKey: process.env.ROLLOUTLAB_SDK_KEY! });

if (flags.isEnabled("checkout.one-page", { key: user.id, plan: user.plan })) {
  return renderOnePageCheckout();
}
return renderClassicCheckout();
```

Rules: read the flag once per request/render, pass a stable `key` (user or account id), and
include attributes you might target on (plan, country, appVersion, email domain). Never put PII
you don't need into the context. Add tests for both paths.

## 4. Roll out
1. `set_rollout` development → `percentage: 100`. Verify with `explain_flag`.
2. staging → 100%.
3. production → 1% → 10% → 50% → 100%, with a `reason` each time. Between steps, check errors
   and key metrics with the user (or their monitoring tools if connected).
4. To target first: `upsert_targeting_rule` (e.g. `email endsWith @company.com` → `on`) before
   opening the percentage.

Production is usually **protected**. Your change comes back as `pending_approval` with a change
request id. Tell the user plainly: "Change request cr_… is waiting for your approval
(`npx rolloutlab approve cr_…` or the dashboard)." Don't retry or try to work around it.

## 5. Something's wrong
`toggle_flag` with `enabled: false` in the affected environment is the kill switch — it takes
effect within the SDK's polling interval, no deploy needed. Then investigate with `explain_flag`
and `get_audit_log`.
