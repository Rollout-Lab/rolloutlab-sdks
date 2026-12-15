---
name: flags
description: "Show the Rollout Lab flags in this project and where each one is on. Use when the user asks what flags exist, what's on in production, or for the state of one flag."
argument-hint: "[flag key or search] [environment]"
---

# Show flags

Input: `$ARGUMENTS` (optional search text and environment).

1. Use `project` from `.rolloutlab.json` (or the connect skill).
2. One flag named: call `get_flag` and show each environment on one line: on/off, rollout %, rules
   count. Add the `dashboardUrl`.
3. Otherwise call `list_flags` (with `query` if given) and show a short table: key, description,
   and on/off plus % per environment. Mark temporary flags at 100% for 14+ days as cleanup candidates
   and point to `/rolloutlab:flag-cleanup`.
4. Keep it short. More than 25 flags: show the 25 most recently changed and say how many more exist.
