---
name: rolloutlab-cleanup
description: "Remove stale Rollout Lab feature flags from the codebase. Use when the user asks to clean up flags, reduce flag debt, remove fully rolled-out flags, or when you notice a flag check for a feature that is already at 100%."
---

# Cleaning up stale flags

1. Call `find_stale_flags` (default: unchanged for 14 days). Each result has `keepVariation` —
   the code path that stays.
2. Call `scan_code_references` with `path: "."` to find every reference, plus flags that are
   in code but unknown to Rollout Lab (usually typos — report them). The hosted server doesn't
   have that tool: run `npx -y rolloutlab@latest scan . --json` if the CLI is signed in, or search
   the repo for each flag key yourself.
3. For each stale flag, one at a time:
   - Replace the flag check with the `keepVariation` path. For `on`, keep the new code; for
     `off`/`control`, keep the old code.
   - Delete the now-dead branch, helpers, styles and tests that only served it.
   - Run the project's tests and linters. Fix anything you broke.
4. Only after the code no longer references it, call `archive_flag`. If the flag is still
   referenced in another repo you can't see, say so and skip archiving.
5. Summarize: flags removed, lines deleted, anything you left alone and why.

Never archive a flag whose `keepVariation` is null without asking — it's still splitting traffic.
Prefer one commit (or PR) per flag so each removal is easy to revert.
