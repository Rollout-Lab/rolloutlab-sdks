# @rolloutlab/js

[Rollout Lab](https://rolloutlab.dev) SDK for JavaScript and TypeScript: feature flags, percentage rollouts and
experiments in browsers, Node, Deno, Bun and edge runtimes.

```sh
npm install @rolloutlab/js
```

## Server

With a server key, the SDK downloads the rules and evaluates flags in your process.

```ts
import { createClient } from "@rolloutlab/js";

const flags = createClient({ sdkKey: process.env.ROLLOUTLAB_SERVER_KEY! });
await flags.ready();

if (flags.isEnabled("checkout.one-page", { key: user.id, plan: user.plan })) {
  // new checkout
}
```

Keep server keys out of browser code.

## Browser

With a client key, the API evaluates flags for the current context, so your rules never leave the server.

```ts
const flags = createClient({ sdkKey: CLIENT_KEY, context: { key: user.id } });
await flags.ready();

const layout = flags.string("pricing.layout", "monthly");
flags.track("subscribe"); // conversion for experiments
```

Call `flags.close()` before the process exits to send any queued events.

Set `baseUrl` to use a server other than `https://api.rolloutlab.dev`.
