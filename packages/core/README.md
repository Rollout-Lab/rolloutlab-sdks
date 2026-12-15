# @rolloutlab/core

The flag evaluation engine and experiment statistics behind [Rollout Lab](https://rolloutlab.dev). Zero dependencies.
It runs in Node, browsers, Deno, Bun and edge runtimes.

**Most apps want [`@rolloutlab/js`](https://www.npmjs.com/package/@rolloutlab/js)**, which fetches your flags, keeps
them up to date and sends events, and uses this package to evaluate. Use `@rolloutlab/core` on its own when you already
have a flag ruleset and only need to evaluate it, for example in tests, a build step or your own tooling.

```sh
npm install @rolloutlab/core
```

## Evaluate a flag

```ts
import { booleanFlag, evaluate, percentRollout } from "@rolloutlab/core";

const flag = booleanFlag("checkout.one-page", {
  enabled: true,
  rules: [
    { id: "paid-plans", clauses: [{ attribute: "plan", op: "in", values: ["pro", "team"] }], serve: { variation: "on" } },
  ],
  fallthrough: percentRollout(10), // 10% of everyone else
});

const result = evaluate(flag, { key: "user-123", plan: "pro" }, false);
result.value;     // true
result.variation; // "on"
result.reason;    // { kind: "RULE_MATCH", ruleId: "paid-plans", inRollout: false }
```

`evaluate(flag, context, fallback)` never throws. A missing flag returns the fallback with reason
`{ kind: "ERROR", errorKind: "FLAG_NOT_FOUND" }`. `evaluateAll(flags, context)` evaluates a whole ruleset, and
`validateFlag(flag)` lists problems in a flag definition, such as a rule that serves a variation that doesn't exist.

The flag format is the one the [SDK API](https://rolloutlab.dev/docs/api/#sdk-api) returns from `GET /sdk/v1/flags`.

## Bucketing

`hash32(input)` and `bucket(seed, value)` decide which percentage-rollout bucket a context falls in. Every Rollout Lab
SDK, in every language, gives the same answer for the same flag and context, because they're all tested against cases
generated from this package.

## Experiment statistics

```ts
import { analyzeExperiment } from "@rolloutlab/core";

const analysis = analyzeExperiment(
  [
    { variation: "control", exposures: 5120, conversions: 410 },
    { variation: "one-page", exposures: 5088, conversions: 468 },
  ],
  { control: "control" },
);
analysis.winner;  // "one-page" when the lift is significant
analysis.summary; // a plain-language paragraph you can paste into a PR
```

Each variant gets its conversion rate, lift, two-sided p-value, chance to beat control and a 95% confidence interval.
`srmDetected` warns when the traffic split doesn't match the expected weights, so you know not to trust the result.
`srmTest`, `normalCdf` and `chiSquarePValue` are exported too.

## Help

- Docs: [rolloutlab.dev/docs](https://rolloutlab.dev/docs/), and [Experiments](https://rolloutlab.dev/docs/experiments/)
  for how results are computed
- Bugs and questions: [GitHub issues](https://github.com/Rollout-Lab/rolloutlab-sdks/issues)
- What changed: [CHANGELOG.md](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).
