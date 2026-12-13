# Rollout Lab agent plugin

One plugin, two agents: works in **Claude Code** (`.claude-plugin/`) and **Grok Build** (`.grok-plugin/`).
It bundles the `rolloutlab` MCP server, three skills (flags, cleanup, experiments) and slash commands.

## Install

Set an agent token first (Dashboard → Tokens → "Agent", or `POST /api/v1/tokens`):

```sh
export ROLLOUTLAB_TOKEN=rl_agent_...
```

**Claude Code**
```
/plugin marketplace add Rollout-Lab/rolloutlab-sdks
/plugin install rolloutlab@rolloutlab
```

**Grok Build**
```sh
grok plugin install ./integrations/agent-plugin --trust   # from a clone, or via the marketplace once listed
```

**Anything else with MCP** (Cursor, Codex, Windsurf, Zed, VS Code…) — run `npx rolloutlab init --project <key>`
in your repo, or add this server by hand:

```json
{ "mcpServers": { "rolloutlab": { "command": "npx", "args": ["-y", "rolloutlab@latest", "mcp"] } } }
```

Grok Build and Codex use TOML:

```toml
[mcp_servers.rolloutlab]
command = "npx"
args = ["-y", "rolloutlab@latest", "mcp"]
```

## What the agent can do
`detect_project` · `create_flag` · `set_rollout` · `toggle_flag` · `upsert_targeting_rule` · `explain_flag` ·
`find_stale_flags` · `scan_code_references` · `archive_flag` · `restore_flag` · `create_experiment` ·
`get_experiment_results` · `list_change_requests` · `get_audit_log` and more.

Agent tokens can't change protected environments (production by default) directly. Those changes
become change requests that a human approves, and every agent action is labeled in the audit log
with the tool that made it (e.g. `mark-laptop via claude-code`).
