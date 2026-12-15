import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Api, ApiError } from "./api.js";
import type { Config } from "./config.js";

export const VERSION = "0.2.0";

const ok = (data: unknown, note?: string) => ({
  content: [{ type: "text" as const, text: (note ? `${note}\n\n` : "") + JSON.stringify(data, null, 2) }],
});
const fail = (e: unknown) => ({
  isError: true,
  content: [
    {
      type: "text" as const,
      text:
        e instanceof ApiError
          ? `Rollout Lab API error ${e.status}: ${e.message}\n${JSON.stringify(e.body, null, 2)}`
          : `Error: ${(e as Error).message ?? String(e)}`,
    },
  ],
});

const env = z.string().optional().describe("Environment key, e.g. development, int, production. Defaults to the configured environment.");
const project = z.string().optional().describe("Project key. Defaults to ROLLOUTLAB_PROJECT / .rolloutlab.json.");

const ClauseShape = z.object({
  attribute: z.string().describe('Context attribute, dotted paths allowed: "email", "account.plan", "appVersion"'),
  op: z.enum(["in", "notIn", "contains", "startsWith", "endsWith", "matches", "lt", "lte", "gt", "gte", "semverEq", "semverLt", "semverGt", "exists"]),
  values: z.array(z.union([z.string(), z.number(), z.boolean()])).default([]),
  negate: z.boolean().optional(),
});

export interface ToolOptions {
  /** Scans local source for flag references. Only the local (stdio) server has a filesystem to scan. */
  scan?: (path: string, flags: any[]) => unknown;
  /** Detects the projects in a repo and the SDK each needs (ROL-59). Local server only, like scan. */
  detect?: (path: string) => unknown;
  /** The hosted server at mcp.rolloutlab.dev: no local files and no repo defaults. */
  remote?: boolean;
}

/**
 * Builds the Rollout Lab MCP server with every tool and prompt. Free of Node-only imports, so the same tools run in the
 * local stdio server (`rolloutlab mcp`) and in the hosted one on Cloudflare Workers.
 */
export function createMcpServer(baseCfg: Config, fetchImpl?: typeof fetch, opts: ToolOptions = {}) {
  const server = new McpServer(
    { name: "rolloutlab", version: VERSION },
    {
      instructions: [
        "Rollout Lab manages feature flags, percentage rollouts and A/B/n experiments.",
        ...(opts.detect ? ["When adding Rollout Lab to a repo, call detect_project first and install the SDK it recommends with the package manager it reports; if the SDK isn't released, use the REST API it points to instead of inventing a package."] : []),
        "Call get_agent_policy first: it says what this org lets agents do and where, and gives the team's instructions for agents. Follow them.",
        "Workflow for shipping a change behind a flag: create_flag (starts OFF everywhere) → wrap the code path with the SDK →",
        "set_rollout in development at 100% → int → production at 1/10/50/100%. Always include a short `reason`.",
        "Production is usually protected: your changes there come back as pending change requests that a human approves. Tell the user the change-request id. Big rollout jumps can need approval too, and a 403 agent_policy or 429 agent_daily_cap means the org's settings don't allow the change: tell the user, don't retry.",
        "Use explain_flag to debug why a user sees a value. Use find_stale_flags + scan_code_references to clean up flags that are fully rolled out.",
        "Flag keys are lowercase kebab-case, optionally namespaced with dots: checkout.one-page.",
        "Always pass a short `reason` with changes — projects can require one in some or all environments (often just protected ones like production) and reject changes there without one (422 reason_required).",
        ...(opts.remote
          ? ["This is the hosted server: there is no default project, so call list_projects first and pass `project`. scan_code_references isn't available here; search the code yourself for flag keys before archiving a flag. detect_project isn't either: read the repo's manifest files (package.json, pubspec.yaml, pyproject.toml, go.mod…) to pick the SDK."]
          : []),
      ].join(" "),
    },
  );

  const api = (p?: string, e?: string) => new Api({ ...baseCfg, project: p ?? baseCfg.project, environment: e ?? baseCfg.environment }, fetchImpl);
  const wrap = <A>(fn: (a: A) => Promise<ReturnType<typeof ok>>) => async (a: A) => {
    try {
      return await fn(a);
    } catch (e) {
      return fail(e);
    }
  };

  server.registerTool(
    "whoami",
    { title: "Who am I", description: "Show the authenticated actor, plan and usage. Call first to confirm the connection.", inputSchema: {}, annotations: { readOnlyHint: true } },
    wrap(async () => {
      const a = api();
      return ok({ ...(await a.me()), usage: await a.usage(), defaults: { project: baseCfg.project, environment: baseCfg.environment ?? "development", url: baseCfg.url } });
    }),
  );

  server.registerTool(
    "list_projects",
    { description: "List projects and their environments.", inputSchema: {}, annotations: { readOnlyHint: true } },
    wrap(async () => ok(await api().projects())),
  );

  server.registerTool(
    "create_project",
    { description: "Create a project. It gets development, int and production environments; production is protected.", inputSchema: { key: z.string(), name: z.string().optional() } },
    wrap(async ({ key, name }: { key: string; name?: string }) => ok(await api().createProject(key, name), "Project created. Save the SDK keys below in the app's environment config (server keys are secrets)." )),
  );

  server.registerTool(
    "list_labels",
    { description: "List the project's flag labels (name, color, description, how many flags use each). Put labels on flags with update_flag's tags.", inputSchema: { project }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p }: { project?: string }) => ok(await api(p).labels())),
  );

  server.registerTool(
    "create_label",
    { description: "Create a flag label in the project. Reuse an existing label from list_labels when one fits.", inputSchema: { project, name: z.string().min(1).max(50), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), description: z.string().max(200).optional() } },
    wrap(async ({ project: p, ...label }: { project?: string; name: string; color?: string; description?: string }) => ok(await api(p).createLabel(label))),
  );

  server.registerTool(
    "list_flags",
    {
      description: "List flags with their per-environment state (enabled, rollout, rules, last evaluated).",
      inputSchema: { project, query: z.string().optional().describe("Substring match on key/name/description"), tag: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, query, tag }: { project?: string; query?: string; tag?: string }) => {
      const flags = await api(p).flags({ q: query, tag });
      // compact view keeps context small
      return ok(
        flags.map((f) => ({
          key: f.key,
          kind: f.kind,
          description: f.description,
          tags: f.tags,
          temporary: f.temporary,
          environments: Object.fromEntries(
            Object.entries(f.environments as Record<string, any>).map(([k, v]) => [
              k,
              { enabled: v.enabled, serving: "variation" in (v.fallthrough ?? {}) ? v.fallthrough.variation : v.fallthrough?.rollout, rules: v.rules?.length ?? 0, protected: v.protected },
            ]),
          ),
        })),
      );
    }),
  );

  server.registerTool(
    "get_flag",
    { description: "Full definition and targeting for one flag in every environment.", inputSchema: { project, flag: z.string() }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p, flag }: { project?: string; flag: string }) => ok(await api(p).flag(flag))),
  );

  server.registerTool(
    "create_flag",
    {
      description:
        "Create a feature flag. Boolean flags get off/on variations automatically. For multivariate or remote-config flags pass variations; the first variation is the control/off value. New flags are OFF in every environment.",
      inputSchema: {
        project,
        key: z.string().describe("kebab-case, optionally namespaced: checkout.one-page"),
        description: z.string().describe("What the flag gates and why — shows up for humans in the dashboard"),
        kind: z.enum(["boolean", "string", "number", "json"]).default("boolean"),
        variations: z.array(z.object({ key: z.string(), value: z.any(), description: z.string().optional() })).optional(),
        tags: z.array(z.string()).optional(),
        temporary: z.boolean().default(true).describe("Release flags are temporary; set false for permanent ('forever') flags like kill switches and long-lived config"),
      },
    },
    wrap(async ({ project: p, ...input }: Record<string, any>) => {
      const f = await api(p).createFlag(input);
      return ok(f, `Created "${f.key}" (OFF everywhere). Next: wrap the code path, then set_rollout in development.`);
    }),
  );

  server.registerTool(
    "toggle_flag",
    {
      description: "Turn a flag on or off in one environment (the kill switch). Off serves the off variation to everyone.",
      inputSchema: { project, environment: env, flag: z.string(), enabled: z.boolean(), reason: z.string().describe("Why — recorded in the audit log") },
    },
    wrap(async ({ project: p, environment: e, flag, enabled, reason }: any) => ok(await api(p, e).toggle(flag, enabled, e, reason))),
  );

  server.registerTool(
    "set_rollout",
    {
      description:
        "Set what a flag serves to everyone not matched by rules: a percentage of 'on' for boolean flags, explicit weights for multivariate flags, or one fixed variation. Also enables the flag. Rollouts are sticky per context key, so raising 10% → 50% keeps the original 10%.",
      inputSchema: {
        project,
        environment: env,
        flag: z.string(),
        percentage: z.number().min(0).max(100).optional().describe("Boolean flags: % of contexts that get 'on'"),
        weights: z.record(z.string(), z.number()).optional().describe('Multivariate: {"control": 50, "treatment": 50}'),
        variation: z.string().optional().describe("Serve one variation to everyone"),
        bucketBy: z.string().optional().describe('Attribute to split on instead of context key, e.g. "accountId" so whole teams move together'),
        reason: z.string(),
      },
    },
    wrap(async ({ project: p, environment: e, flag, ...body }: any) => {
      const r = await api(p, e).rollout(flag, body, e);
      return ok(r, r.status === "pending_approval" ? `Change request ${r.changeRequest} is waiting for a human to approve. Tell the user.` : undefined);
    }),
  );

  server.registerTool(
    "upsert_targeting_rule",
    {
      description: "Add or replace a targeting rule (matched by id). All clauses in a rule must match (AND); use separate rules for OR. Rules are checked in order before the rollout.",
      inputSchema: {
        project,
        environment: env,
        flag: z.string(),
        id: z.string().describe("Stable rule id, e.g. internal-staff"),
        description: z.string().optional(),
        clauses: z.array(ClauseShape).min(1),
        serveVariation: z.string().optional(),
        serveWeights: z.record(z.string(), z.number()).optional(),
        reason: z.string(),
      },
    },
    wrap(async ({ project: p, environment: e, flag, id, description, clauses, serveVariation, serveWeights, reason }: any) => {
      const serve = serveWeights
        ? { rollout: Object.entries(serveWeights).map(([variation, weight]) => ({ variation, weight: Number(weight) * 1000 })) }
        : { variation: serveVariation ?? "on" };
      return ok(await api(p, e).upsertRule(flag, { id, description, clauses, serve }, e, reason));
    }),
  );

  server.registerTool(
    "delete_targeting_rule",
    { description: "Remove a targeting rule by id.", inputSchema: { project, environment: env, flag: z.string(), id: z.string() }, annotations: { destructiveHint: true } },
    wrap(async ({ project: p, environment: e, flag, id }: any) => ok(await api(p, e).deleteRule(flag, id, e))),
  );

  server.registerTool(
    "explain_flag",
    {
      description: "Show exactly what each flag (or the given flags) would serve to a context, and why (OFF, TARGET_MATCH, RULE_MATCH, FALLTHROUGH). Use this to debug 'why does user X see Y'.",
      inputSchema: { project, environment: env, context: z.record(z.string(), z.any()).describe('Must include "key", e.g. {"key": "user-123", "email": "a@b.com", "plan": "pro"}'), flags: z.array(z.string()).optional() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, environment: e, context, flags }: any) => ok(await api(p, e).explain(context, e, flags))),
  );

  server.registerTool(
    "get_flag_history",
    {
      description: "Who changed a flag, when, in which environment, the comment they left, and the resulting state. Use to answer 'who turned this on?' or to review a rollout.",
      inputSchema: { project, flag: z.string(), limit: z.number().default(30) },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, flag, limit }: any) => ok(await api(p).history(flag, limit))),
  );

  server.registerTool(
    "get_flag_stats",
    {
      description: "How many times a flag was served (per environment, variation and day), how old it is, and whether it's permanent.",
      inputSchema: { project, flag: z.string(), days: z.number().default(30) },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, flag, days }: any) => ok(await api(p).stats(flag, days))),
  );

  server.registerTool(
    "get_project_insights",
    {
      description: "Project-wide flag report: counts, age buckets, permanent vs temporary, flags by tag, most and never served in the last 30 days, oldest temporary flags.",
      inputSchema: { project },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p }: any) => ok(await api(p).insights())),
  );

  server.registerTool(
    "archive_flag",
    {
      description: "Archive a flag so SDKs stop receiving it. Only do this after the flag is removed from code (use scan_code_references to confirm).",
      inputSchema: { project, flag: z.string() },
      annotations: { destructiveHint: true },
    },
    wrap(async ({ project: p, flag }: any) => ok(await api(p).archiveFlag(flag))),
  );

  server.registerTool(
    "restore_flag",
    {
      description: "Restore an archived flag. It comes back with the targeting it had in each environment when it was archived.",
      inputSchema: { project, flag: z.string() },
    },
    wrap(async ({ project: p, flag }: any) => ok(await api(p).restoreFlag(flag))),
  );

  server.registerTool(
    "find_stale_flags",
    {
      description: "Flags that are safe to remove: serving one variation to everyone for N days, never evaluated, or temporary and old. Each result says which variation's code path to keep.",
      inputSchema: { project, days: z.number().default(14) },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, days }: any) => ok(await api(p).staleFlags(days))),
  );

  if (opts.scan) {
    const scan = opts.scan;
    server.registerTool(
      "scan_code_references",
      {
        description: "Scan a directory for flag references. Reports where each flag is used, keys used in code that don't exist in Rollout Lab, and flags no longer referenced (safe to archive).",
        inputSchema: { project, path: z.string().default(".").describe("Directory to scan, relative to the server's cwd") },
        annotations: { readOnlyHint: true },
      },
      wrap(async ({ project: p, path }: any) => ok(scan(path, await api(p).flags()))),
    );
  }

  if (opts.detect) {
    const detect = opts.detect;
    server.registerTool(
      "detect_project",
      {
        description:
          "Find the projects in a repo (one level down too, for monorepos) by reading manifest files: language, framework, package manager, server or client side, whether a Rollout Lab SDK is already installed, and the SDK package and install command to use. Call this first when adding Rollout Lab to a repo. Works offline.",
        inputSchema: { path: z.string().default(".").describe("Repo root, relative to the server's cwd") },
        annotations: { readOnlyHint: true },
      },
      wrap(async ({ path }: any) => ok(detect(path))),
    );
  }

  server.registerTool(
    "create_experiment",
    {
      description:
        "Create an A/B/n experiment on an existing flag. Optionally set the traffic split (weights) at the same time. The SDK records exposures automatically; your app must call track(metric) on conversion.",
      inputSchema: {
        project,
        key: z.string(),
        flag: z.string(),
        environment: z.string().default("production"),
        metric: z.string().describe("Event name your app sends with track(), e.g. signup, purchase"),
        hypothesis: z.string(),
        control: z.string().optional(),
        weights: z.record(z.string(), z.number()).optional(),
        start: z.boolean().default(false),
      },
    },
    wrap(async ({ project: p, start, ...input }: any) => {
      const a = api(p);
      const x = await a.createExperiment(input);
      const started = start ? await a.experimentAction(input.key, "start") : undefined;
      return ok({ ...x, ...(started ?? {}) });
    }),
  );

  server.registerTool(
    "start_or_stop_experiment",
    { description: "Start (begins counting exposures) or stop an experiment.", inputSchema: { project, key: z.string(), action: z.enum(["start", "stop"]) } },
    wrap(async ({ project: p, key, action }: any) => ok(await api(p).experimentAction(key, action))),
  );

  server.registerTool(
    "get_experiment_results",
    {
      description: "Conversion rate, lift, p-value, chance to beat control and a sample-ratio-mismatch check per variation, plus a plain-English summary you can paste into a PR or chat.",
      inputSchema: { project, key: z.string() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, key }: any) => {
      const r = await api(p).results(key);
      return ok(r, r.summary);
    }),
  );

  server.registerTool(
    "list_experiments",
    { description: "List experiments and their status.", inputSchema: { project }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p }: any) => ok(await api(p).experiments())),
  );

  server.registerTool(
    "get_agent_policy",
    {
      description:
        "Your org's AI & agents settings: what agents may do (create, archive, toggle, roll out, change targeting), in which environments, when a person must approve, the largest rollout step and daily change cap, and your team's instructions for agents. Call it before making changes and follow the instructions it returns.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    wrap(async () => {
      const r = await api().agentPolicy();
      return ok({ policy: r.policy, changesLast24h: r.changesLast24h, environments: r.environments }, r.policy?.instructions ? `Your team's instructions for agents:\n${r.policy.instructions}` : undefined);
    }),
  );

  server.registerTool(
    "list_change_requests",
    { description: "Pending changes to protected environments waiting for human approval.", inputSchema: { project }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p }: any) => ok(await api(p).changeRequests())),
  );

  server.registerTool(
    "get_audit_log",
    { description: "Recent changes: who (human or which agent) changed what, and why.", inputSchema: { project, limit: z.number().default(20) }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p, limit }: any) => ok(await api(p).audit(limit))),
  );

  server.registerPrompt(
    "ship-behind-flag",
    { description: "Guide: put the current change behind a new flag and roll it out safely.", argsSchema: { feature: z.string().describe("What you're shipping") } },
    ({ feature }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Ship "${feature}" behind a Rollout Lab flag. 1) Pick a kebab-case key and create_flag with a clear description. 2) Wrap the new code path with the Rollout Lab SDK (keep the old path as the fallback). 3) set_rollout in development to 100% and verify with explain_flag. 4) Propose a production plan (1% → 10% → 50% → 100%) and start it with set_rollout; if it returns a change request, give me the id.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "clean-up-flags",
    { description: "Guide: find fully-rolled-out flags and remove them from the code.", argsSchema: {} },
    () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: "Run find_stale_flags and scan_code_references on this repo. For each stale flag, remove the flag check and keep the code path for keepVariation, delete dead code and tests for the other path, run the tests, then archive_flag. Summarize what you removed.",
          },
        },
      ],
    }),
  );

  return server;
}
