# Contributing

Thanks for helping. This repo holds the open-source parts of Rollout Lab: the evaluation engine
(`@rolloutlab/core`), every language SDK under `packages/`, the CLI and MCP server (`rolloutlab`)
and the agent plugin. The hosted API and dashboard are not in this repo. The Swift, PHP and Go mirrors
(rolloutlab-swift, rolloutlab-php, rolloutlab-go) are read-only copies; send changes here.

```sh
npm install
npm run build
npm test
```

- Node 22.13+. TypeScript, ESM, strict.
- `packages/core` has zero runtime dependencies and must run in browsers and edge runtimes. No Node APIs.
- Bucketing (`packages/core/src/hash.ts`) is a compatibility contract with every SDK. Its output must never change.
- Open an issue before a large change so we can agree on the approach.

The code here is synced from Rollout Lab's main repository. Pull requests are welcome; accepted changes are
applied upstream and appear here on the next sync.
