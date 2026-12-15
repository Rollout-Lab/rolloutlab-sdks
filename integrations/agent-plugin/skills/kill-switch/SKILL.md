---
name: kill-switch
description: "Turn a Rollout Lab flag off in one environment right now. Use when something is broken behind a flag, the user says kill, turn off, disable or roll back a flag."
argument-hint: "<flag> [environment] [reason]"
---

# Kill switch

Input: `$ARGUMENTS`. Missing environment: ask, and suggest `production` if the user is talking
about an incident. Missing reason: ask for one short line; in an incident, write "Incident: <what
the user said>" and go.

1. Use `project` from `.rolloutlab.json` (or the connect skill).
2. Call `toggle_flag` with `enabled: false`, the environment and the reason. SDKs pick it up within
   their polling interval; no deploy needed.
3. If it comes back `pending_approval`, say right away: "Production is protected. Change request
   cr_… needs a person to approve it now (dashboard or `npx rolloutlab approve cr_…`)."
4. After it applies, call `get_flag_history` (limit 5) and say who last changed the flag and when,
   so the user knows what was rolled back. Offer `explain_flag` for an affected user.
