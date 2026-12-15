---
description: "Put the current change behind a new Rollout Lab flag and start a safe rollout"
argument-hint: "<what you're shipping>"
---
Ship "$ARGUMENTS" behind a Rollout Lab feature flag using the rolloutlab-flags skill: create the flag, wrap the new code path (keep the old one as fallback, test both), roll out to 100% in development and verify with explain_flag, then propose and start the production rollout plan. If production returns a change request, give me its id.
