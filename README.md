# Rollout Lab SDKs

**Feature flags your agent runs for you.** This repo holds the open-source parts of
[Rollout Lab](https://rolloutlab.dev), under the MIT license.

```
packages/
  core/          @rolloutlab/core: evaluation engine + experiment stats (zero deps, runs anywhere)
  js/            @rolloutlab/js: SDK for browsers, Node, Bun, Deno and edge runtimes
  cli/           rolloutlab: CLI + MCP server (`npx rolloutlab mcp`)
integrations/
  agent-plugin/  One plugin for Claude Code (.claude-plugin) and Grok Build (.grok-plugin)
```

Docs: https://rolloutlab.dev/docs

## Install

```sh
npm i @rolloutlab/js     # SDK
npx rolloutlab --help    # CLI and MCP server
```

```ts
import { createClient } from "@rolloutlab/js";

const flags = createClient({ sdkKey: process.env.ROLLOUTLAB_SERVER_KEY! });
await flags.ready();
if (flags.isEnabled("checkout.one-page", { key: user.id })) { /* new path */ }
```

## Agent plugin

- **Claude Code:** `/plugin marketplace add Rollout-Lab/rolloutlab-sdks` then `/plugin install rolloutlab@rolloutlab`
- **Grok Build:** `grok plugin install ./integrations/agent-plugin --trust`

## Develop

```sh
npm install
npm run build
npm test
```

The JS SDK and CLI integration tests run against the hosted API's test harness in Rollout Lab's main
repository before each sync. This repo's tests cover the engine and build every package.

## License

MIT. See [LICENSE](LICENSE).
