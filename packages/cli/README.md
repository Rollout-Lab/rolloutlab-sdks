# rolloutlab

The [Rollout Lab](https://rolloutlab.dev) CLI and MCP server. Manage feature flags, rollouts and experiments from your
terminal or your coding agent. Requires Node 22.13 or later.

```sh
npx rolloutlab login --token <token>
npx rolloutlab init --project my-app   # wire this repo for Claude Code, Cursor, Codex and others
npx rolloutlab flags create checkout.one-page --description "New one-page checkout"
npx rolloutlab flags rollout checkout.one-page 10 --env production --reason "start canary"
npx rolloutlab --help
```

## MCP server

```json
{
  "mcpServers": {
    "rolloutlab": { "command": "npx", "args": ["-y", "rolloutlab@latest", "mcp"] }
  }
}
```

Set `ROLLOUTLAB_TOKEN` to an agent token. Changes an agent makes to a protected environment become change requests that
a person approves.

Set `ROLLOUTLAB_URL` to use a server other than `https://api.rolloutlab.dev`.
