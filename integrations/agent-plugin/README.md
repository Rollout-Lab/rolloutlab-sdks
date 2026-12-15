# Rollout Lab

Feature flags, percentage rollouts and A/B/n experiments that Claude can run for you. Ask Claude to put a
change behind a flag and it creates the flag in Rollout Lab, wraps the code with your SDK, turns it on in
development and proposes a safe production rollout. It can also flip a kill switch, explain why a user
sees a variation, read experiment results and remove stale flags from your code.

## Set up

1. Add the plugin.
2. Connect the **rolloutlab** connector and sign in with your Rollout Lab account. In Claude Code, run
   `/mcp`, pick **rolloutlab** and choose **Authenticate**. There is no token to copy.
3. Run `/rolloutlab:connect` in a repository to pick the project. It writes `.rolloutlab.json` with the
   project and environment keys (never a token).

Don't have an account? Sign up at [rolloutlab.dev](https://rolloutlab.dev).

## Use it

Ask in plain words, such as "put the new checkout behind a flag", or use a command:

| Command | What it does |
| --- | --- |
| `/rolloutlab:create-flag <key or idea>` | Create a flag, checking for duplicates first |
| `/rolloutlab:rollout <flag> <environment> <percent>` | Roll a flag out to a share of users |
| `/rolloutlab:kill-switch <flag> [environment]` | Turn a flag off right now |
| `/rolloutlab:flags [search]` | Show flags and where each one is on |
| `/rolloutlab:ship-behind-flag <change>` | Create, wrap, test and roll out in one go |
| `/rolloutlab:flag-cleanup` | Remove fully rolled-out flags from the code, then archive them |
| `/rolloutlab:experiment-report [key]` | A plain-language verdict on an experiment |

## Safety

Claude signs in with an agent token that can't change protected environments (production by default) on
its own. Those changes become change requests that a person approves in the dashboard. Your
organization's agent policy (Settings > AI & agents) sets what agents may change, the largest rollout
step they may take and a daily cap. Every change Claude makes is labeled in the audit log.

## Data

The plugin connects to the Rollout Lab server at `https://mcp.rolloutlab.dev/mcp` and sends only what a
tool call needs: project, flag and experiment keys, descriptions, targeting rules, rollout settings,
reasons for changes, and the evaluation context you ask it to explain (for example a user id and plan).
It doesn't upload your source code. Sign-in happens in your browser at `app.rolloutlab.dev`. The plugin
runs nothing on your computer and stores nothing itself besides `.rolloutlab.json`; Rollout Lab keeps your flags and audit log as
described in the [privacy policy](https://rolloutlab.dev/legal/#privacy).

Docs: [rolloutlab.dev/docs/agents](https://rolloutlab.dev/docs/agents/) · Support:
[rolloutlab.dev/support](https://rolloutlab.dev/support/)
