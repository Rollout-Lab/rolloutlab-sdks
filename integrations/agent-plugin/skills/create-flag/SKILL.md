---
name: create-flag
description: "Create a Rollout Lab feature flag. Use when the user asks to add, make or create a flag, toggle or kill switch, or names a feature that should be behind a flag. Creates it in Rollout Lab and, when asked, wraps the code."
argument-hint: "<flag key or what it gates> [--wrap]"
---

# Create a flag

Input: `$ARGUMENTS`. It can be a key (`checkout.one-page`), a sentence ("new pricing page"), or empty.
If empty, ask one question: "What should the flag gate?"

1. **Project.** Use `project` from `.rolloutlab.json` at the repo root. If there's none, use the
   connect skill first. Pass `project` on every call.
2. **Key.** Lowercase kebab-case, namespaced by area: `checkout.one-page`, `search.semantic-ranking`.
   Turn a sentence into a key yourself; don't ask unless it's truly unclear.
3. **No duplicates.** Call `list_flags` with `query` set to the last part of the key. If a close match
   exists, show it and ask before making a new one.
4. **Create.** Call `create_flag`:
   - `description`: one plain sentence on what changes for users.
   - `temporary: true` for release flags. `false` for kill switches, ops toggles and long-lived config.
   - Multivariate or config: pass `kind` and `variations`; the first variation is the control.
5. **Dev on (optional).** If the user wants to try it right away, call `set_rollout` in `development`
   with `percentage: 100` and a `reason`. Never touch production here.
6. **Report** in two lines: the key, that it's OFF everywhere (or ON in dev), and the `dashboardUrl`
   from the response as a link.
7. **Code.** If the user said `--wrap`, "and use it", or is in the middle of building the feature, wrap
   the code with the rolloutlab-flags skill (it has the SDK snippet for each language). Otherwise
   show the one-line check for the project's SDK and offer to wrap it.
