# rolloutlab

The [Rollout Lab](https://rolloutlab.dev) CLI and MCP server. Manage feature flags, rollouts and experiments from your
terminal or your coding agent. Requires Node 22.13 or later.

```sh
npx rolloutlab login                   # opens your browser; saves a CLI token and an agent token
npx rolloutlab init --project my-app   # wire this repo for Claude Code, Codex, Grok Build and others
npx rolloutlab flags create checkout.one-page --description "New one-page checkout"
npx rolloutlab flags rollout checkout.one-page 10 --env production --reason "start canary"
npx rolloutlab --help
```

## MCP server

`npx rolloutlab init` writes the config for Claude Code, Codex and Grok Build. For any other client that runs local MCP
servers, the command is `npx -y rolloutlab@latest mcp` over stdio:

```json
{
  "mcpServers": {
    "rolloutlab": { "command": "npx", "args": ["-y", "rolloutlab@latest", "mcp"] }
  }
}
```

The server uses the agent token that `rolloutlab login` saved, or `ROLLOUTLAB_TOKEN` if set. Changes an agent makes to a
protected environment become change requests that a person approves.

Setup for each tool (VS Code, Windsurf, Zed and more): https://rolloutlab.dev/docs/agents/
