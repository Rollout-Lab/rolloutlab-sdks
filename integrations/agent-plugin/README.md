# Rollout Lab agent plugin

One plugin, two agents: works in **Claude Code** (`.claude-plugin/`) and **Grok Build** (`.grok-plugin/`).
It bundles the Rollout Lab MCP server, skills and slash commands.

- **Claude Code** connects to the hosted server (`https://mcp.rolloutlab.dev/mcp`) and signs in from the
  browser. Nothing to install, no token to copy. `plugin.json` declares it, and it replaces the
  `rolloutlab` entry in `.mcp.json`.
- **Grok Build** runs the local server from `.mcp.json` (`npx -y rolloutlab@latest mcp`). It uses the
  agent token from `npx rolloutlab login`, or `ROLLOUTLAB_TOKEN` if set.

## Commands (Claude Code)

| Command | What it does |
| --- | --- |
| `/rolloutlab:connect` | Check sign-in, pick the project, write `.rolloutlab.json` |
| `/rolloutlab:create-flag <key or idea> [--wrap]` | Create a flag (no duplicates), optionally wrap the code |
| `/rolloutlab:rollout <flag> <env> <percent>` | Set a percentage rollout; handles change requests |
| `/rolloutlab:kill-switch <flag> [env]` | Turn a flag off now |
| `/rolloutlab:flags [search] [env]` | Show flags and where they're on |
| `/rolloutlab:ship-behind-flag <change>` | Create, wrap, test, roll out |
| `/rolloutlab:flag-cleanup` | Remove stale flags from the code, then archive them |
| `/rolloutlab:experiment-report [key]` | Plain-language experiment verdict |

Claude also uses the skills on its own when you ask in plain words ("put this behind a flag").

## Install (private for now)

The marketplace file is `.claude-plugin/marketplace.json` at the root of this repo. While the repo is
private, install from a clone:

```
/plugin marketplace add /path/to/rolloutlab
/plugin install rolloutlab@rolloutlab
```

Then run `/mcp`, pick **plugin:rolloutlab:rolloutlab**, choose **Authenticate** and click Allow in the
browser. Run `/rolloutlab:connect` in each repo once. To try changes without installing:
`claude --plugin-dir ./integrations/agent-plugin`. After editing, `/plugin marketplace update rolloutlab`
and `/reload-plugins`, and check with `claude plugin validate ./integrations/agent-plugin --strict`.

To use the test environment instead of prod, add the int server next to the plugin:
`claude mcp add --transport http rolloutlab-int https://mcp-int.rolloutlab.dev/mcp`.

**Claude desktop, claude.ai or Cowork:** run `scripts/package-claude-plugin.sh` to build
`rolloutlab-claude-plugin.zip`, then **Customize > Plugins > Add > Upload plugin** and pick the zip.
Connect **rolloutlab** on the plugin's **Connectors** tab. The zip's `.mcp.json` is the hosted server,
because those apps read remote servers from there.

The public docs keep this plugin "coming soon" with no install steps until it's listed (ROL-260).

**Grok Build**
```sh
grok plugin install ./integrations/agent-plugin --trust   # from a clone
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
`get_experiment_results` · `get_agent_policy` · `list_change_requests` · `get_audit_log` and more.

Agent tokens can't change protected environments (production by default) directly. Those changes
become change requests that a human approves, and every agent action is labeled in the audit log
with the tool that made it (e.g. `mark-laptop via claude-code`).
