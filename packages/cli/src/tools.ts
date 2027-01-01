import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Api, ApiError } from "./api.js";
import type { Config } from "./config.js";
import { PRODUCT_INSTRUCTIONS, registerAirlockTools, registerVigilTools } from "./product-tools.js";

export const VERSION = "0.3.0";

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
const requestApproval = z.boolean().optional().describe("Open a change request instead of applying. Use it after a 403 environment_access: you can't change that environment directly, but a project admin can approve the change.");

const PLAIN_OPS = ["in", "notIn", "contains", "startsWith", "endsWith", "matches", "lt", "lte", "gt", "gte", "semverEq", "semverLt", "semverGt", "exists"] as const;
const ClauseShape = z.object({
  attribute: z.string().describe('Context attribute, dotted paths allowed: "email", "account.plan", "appVersion". For inSegment/notInSegment pass "segment".'),
  op: z.enum([...PLAIN_OPS, "inSegment", "notInSegment"]).describe("inSegment/notInSegment: values are segment keys from list_segments (same environment)"),
  values: z.array(z.union([z.string(), z.number(), z.boolean()])).default([]),
  negate: z.boolean().optional(),
});
const SegmentClauseShape = ClauseShape.extend({ op: z.enum(PLAIN_OPS) });

export interface ToolOptions {
  /** Scans local source for flag references. Only the local (stdio) server has a filesystem to scan. */
  scan?: (path: string, flags: any[]) => unknown;
  /** Detects the projects in a repo and the SDK each needs (ROL-59). Local server only, like scan. */
  detect?: (path: string) => unknown;
  /** The hosted server at mcp.rolloutlab.dev: no local files and no repo defaults. */
  remote?: boolean;
  /** Products in beta this org can use ("vigil", "airlock"). Their tools are listed only when they're named here. */
  products?: string[];
}

type Ann = { title: string; readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: false };
const R = (title: string): Ann => ({ title, readOnlyHint: true, openWorldHint: false });
const W = (title: string, more: { destructiveHint?: boolean; idempotentHint?: boolean } = {}): Ann => ({
  title,
  readOnlyHint: false,
  destructiveHint: more.destructiveHint ?? false,
  idempotentHint: more.idempotentHint ?? false,
  openWorldHint: false,
});

/**
 * MCP tool annotations for every tool. Directories (Claude's connector review) read these to tell read tools from
 * write tools, so every tool states readOnlyHint explicitly. A test checks that no registered tool is missing here.
 */
export const TOOL_ANNOTATIONS: Record<string, Ann> = {
  whoami: R("Who am I"),
  list_projects: R("List projects"),
  create_project: W("Create project"),
  list_labels: R("List flag labels"),
  create_label: W("Create flag label"),
  list_flags: R("List flags"),
  get_flag: R("Get flag"),
  create_flag: W("Create flag"),
  set_flag_client_side: W("Set client-side availability", { idempotentHint: true }),
  toggle_flag: W("Turn flag on or off", { idempotentHint: true }),
  set_rollout: W("Set rollout", { idempotentHint: true }),
  upsert_targeting_rule: W("Add or replace targeting rule", { idempotentHint: true }),
  delete_targeting_rule: W("Delete targeting rule", { destructiveHint: true, idempotentHint: true }),
  explain_flag: R("Explain flag for a user"),
  get_flag_history: R("Flag history"),
  get_flag_stats: R("Flag stats"),
  get_project_insights: R("Project insights"),
  archive_flag: W("Archive flag", { destructiveHint: true, idempotentHint: true }),
  restore_flag: W("Restore flag", { idempotentHint: true }),
  find_stale_flags: R("Find stale flags"),
  scan_code_references: R("Scan code for flag references"),
  detect_project: R("Detect project type"),
  create_experiment: W("Create experiment"),
  start_or_stop_experiment: W("Start or stop experiment", { idempotentHint: true }),
  get_experiment_results: R("Experiment results"),
  list_experiments: R("List experiments"),
  get_agent_policy: R("Agent policy"),
  list_change_requests: R("List change requests"),
  schedule_flag_change: W("Schedule a flag change"),
  list_scheduled_changes: R("List scheduled changes"),
  cancel_scheduled_change: W("Cancel a scheduled change", { destructiveHint: true, idempotentHint: true }),
  get_audit_log: R("Audit log"),
  list_segments: R("List segments"),
  upsert_segment: W("Create or update segment", { idempotentHint: true }),
  delete_segment: W("Delete segment", { destructiveHint: true, idempotentHint: true }),
  list_flag_groups: R("List flag groups"),
  upsert_flag_group: W("Create or update flag group", { idempotentHint: true }),
  delete_flag_group: W("Delete flag group", { destructiveHint: true, idempotentHint: true }),
  kill_flag_group: W("Kill switch: turn off a flag group", { destructiveHint: true, idempotentHint: true }),
  restore_flag_group: W("Turn a flag group back on", { idempotentHint: true }),
  vigil_overview: R("Vigil: what needs attention"),
  vigil_search_logs: R("Vigil: search logs"),
  vigil_list_errors: R("Vigil: list errors"),
  vigil_get_error: R("Vigil: one error in full"),
  vigil_update_error: W("Vigil: resolve, ignore or reopen an error", { idempotentHint: true }),
  vigil_list_alerts: R("Vigil: alert history"),
  vigil_list_setup: R("Vigil: checks, rules and channels"),
  vigil_save_check: W("Vigil: create or change a check"),
  vigil_delete_check: W("Vigil: delete a check", { destructiveHint: true, idempotentHint: true }),
  vigil_save_rule: W("Vigil: create or change an alert rule"),
  vigil_delete_rule: W("Vigil: delete an alert rule", { destructiveHint: true, idempotentHint: true }),
  airlock_get_settings: R("Airlock: sign-in settings"),
  airlock_set_up: W("Airlock: turn on sign-in"),
  airlock_update_settings: W("Airlock: change sign-in settings", { destructiveHint: true, idempotentHint: true }),
  airlock_list_offers: R("Airlock: list offers"),
  airlock_create_offer: W("Airlock: create an offer"),
  airlock_update_offer: W("Airlock: change an offer", { idempotentHint: true }),
  airlock_list_invite_codes: R("Airlock: list invite codes"),
  airlock_create_invite_code: W("Airlock: create an invite code"),
  airlock_delete_invite_code: W("Airlock: delete an invite code", { destructiveHint: true, idempotentHint: true }),
};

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
        "get_agent_policy says what this org lets agents do and where, plus notes for agents from the org's admins.",
        "Workflow for shipping a change behind a flag: create_flag (starts OFF everywhere) → wrap the code path with the SDK →",
        "set_rollout in development at 100% → int → production at 1/10/50/100%. Always include a short `reason`.",
        "Production is usually protected: your changes there come back as pending change requests that a human approves. Tell the user the change-request id. Big rollout jumps can need approval too, and a 403 agent_policy or 429 agent_daily_cap means the org's settings don't allow the change: tell the user, don't retry. A 403 environment_access means only some people change that environment directly: retry once with requestApproval: true to open a change request.",
        "Use explain_flag to debug why a user sees a value. Use find_stale_flags + scan_code_references to clean up flags that are fully rolled out.",
        "Flag keys are lowercase kebab-case, optionally namespaced with dots: checkout.one-page.",
        "Flag groups (Pro plan and up) hold the flags of one feature or product area and have one kill switch per environment. Name a group after the prefix its flags share: group checkout holds checkout.one-page and checkout.express-pay. When a new flag's prefix matches a group from list_flag_groups, pass `group` to create_flag.",
        "New flags are server-only: browser and mobile apps (client keys) don't receive them. When the flag is read in a web page or a mobile app, pass clientSide { browser, mobile } to create_flag, or call set_flag_client_side.",
        "Always pass a short `reason` with changes — projects can require one in some or all environments (often just protected ones like production) and reject changes there without one (422 reason_required).",
        ...(opts.remote
          ? ["This is the hosted server: there is no default project, so call list_projects first and pass `project`. scan_code_references isn't available here; search the code yourself for flag keys before archiving a flag. detect_project isn't either: read the repo's manifest files (package.json, pubspec.yaml, pyproject.toml, go.mod…) to pick the SDK."]
          : []),
        ...(opts.products ?? []).map((p) => PRODUCT_INSTRUCTIONS[p]).filter((s) => s !== undefined),
      ].join(" "),
    },
  );

  // Every tool gets its title and read/write annotations from TOOL_ANNOTATIONS.
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: any, cb: any) => {
    const ann = TOOL_ANNOTATIONS[name];
    if (!ann) throw new Error(`Tool ${name} needs an entry in TOOL_ANNOTATIONS`);
    const { title, ...hints } = ann;
    return register(name, { ...config, title: config.title ?? title, annotations: { title, ...hints } }, cb);
  }) as typeof server.registerTool;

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
    { title: "Who am I", description: "Show the authenticated actor, plan and usage.", inputSchema: {}, annotations: { readOnlyHint: true } },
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
    { description: "List the project's flag labels (name, color, description, how many flags use each).", inputSchema: { project }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p }: { project?: string }) => ok(await api(p).labels())),
  );

  server.registerTool(
    "create_label",
    { description: "Create a flag label in the project (name, optional color and description).", inputSchema: { project, name: z.string().min(1).max(50), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), description: z.string().max(200).optional() } },
    wrap(async ({ project: p, ...label }: { project?: string; name: string; color?: string; description?: string }) => ok(await api(p).createLabel(label))),
  );

  server.registerTool(
    "list_flags",
    {
      description: "List flags with their per-environment state (enabled, rollout, rules, last evaluated) and flag group. groupOff: true means the flag's group is switched off there, so apps get the off variation whatever `enabled` says.",
      inputSchema: { project, query: z.string().optional().describe("Substring match on key/name/description"), tag: z.string().optional(), group: z.string().optional().describe("Only flags in this flag group (key)") },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, query, tag, group }: { project?: string; query?: string; tag?: string; group?: string }) => {
      const flags = await api(p).flags({ q: query, tag, group });
      // compact view keeps context small
      return ok(
        flags.map((f) => ({
          key: f.key,
          kind: f.kind,
          description: f.description,
          tags: f.tags,
          group: f.group?.key ?? null,
          temporary: f.temporary,
          environments: Object.fromEntries(
            Object.entries(f.environments as Record<string, any>).map(([k, v]) => [
              k,
              { enabled: v.enabled, serving: "variation" in (v.fallthrough ?? {}) ? v.fallthrough.variation : v.fallthrough?.rollout, rules: v.rules?.length ?? 0, protected: v.protected, ...(v.groupOff ? { groupOff: true } : {}) },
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
        group: z.string().optional().describe("Key of an existing flag group to put it in (Pro plan and up). Use the group whose key is the flag key's prefix"),
        temporary: z.boolean().default(true).describe("Release flags are temporary; set false for permanent ('forever') flags like kill switches and long-lived config"),
        clientSide: z
          .object({ browser: z.boolean().optional(), mobile: z.boolean().optional() })
          .optional()
          .describe("Which client-side SDKs (client keys) get the flag. Default: none, server SDKs only. Set browser for web front ends, mobile for iOS/Android/Flutter/React Native"),
      },
    },
    wrap(async ({ project: p, ...input }: Record<string, any>) => {
      const f = await api(p).createFlag(input);
      return ok(f, `Created "${f.key}" (OFF everywhere). Next: wrap the code path, then set_rollout in development.`);
    }),
  );

  server.registerTool(
    "set_flag_client_side",
    {
      description:
        "Choose whether browser and/or mobile apps (client keys) receive a flag. Server SDKs always do. Anyone using a client-side app can read the values it receives, so keep internal flags server-only.",
      inputSchema: { project, flag: z.string(), browser: z.boolean().optional(), mobile: z.boolean().optional() },
    },
    wrap(async ({ project: p, flag, browser, mobile }: any) => {
      const f = await api(p).updateFlag(flag, { clientSide: { browser, mobile } });
      return ok(f, `"${f.key}" client-side: browser ${f.clientSide?.browser ? "on" : "off"}, mobile ${f.clientSide?.mobile ? "on" : "off"}.`);
    }),
  );

  server.registerTool(
    "toggle_flag",
    {
      description: "Turn a flag on or off in one environment. Off serves the off variation to everyone. A flag in a switched-off flag group stays off until the group is turned back on.",
      inputSchema: { project, environment: env, flag: z.string(), enabled: z.boolean(), reason: z.string().describe("Why — recorded in the audit log"), requestApproval },
    },
    wrap(async ({ project: p, environment: e, flag, enabled, reason, requestApproval: ask }: any) => ok(await api(p, e).toggle(flag, enabled, e, reason, ask))),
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
        requestApproval,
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
      description: "Show exactly what each flag (or the given flags) would serve to a context, and why (OFF, TARGET_MATCH, RULE_MATCH, FALLTHROUGH). groupOff names the flag group that keeps a flag off. Answers 'why does user X see Y'.",
      inputSchema: { project, environment: env, context: z.record(z.string(), z.any()).describe('Must include "key", e.g. {"key": "user-123", "email": "a@b.com", "plan": "pro"}'), flags: z.array(z.string()).optional() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, environment: e, context, flags }: any) => ok(await api(p, e).explain(context, e, flags))),
  );

  server.registerTool(
    "get_flag_history",
    {
      description: "Who changed a flag, when, in which environment, the comment they left, and the resulting state. Answers 'who turned this on?'.",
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
      description: "Archive a flag so SDKs stop receiving it. Code that still reads the flag gets its fallback value. Restorable.",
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
      description: "Flags that are safe to remove: temporary flags serving one variation to everyone for N days, flags never evaluated, or temporary and old. Permanent ('forever') flags are only listed when nothing evaluates them. Each result says which variation's code path to keep.",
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
          "Find the projects in a repo (one level down too, for monorepos) by reading manifest files: language, framework, package manager, server or client side, whether a Rollout Lab SDK is already installed, and the SDK package and install command to use. Works offline.",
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
        "Create an A/B/n experiment on an existing flag. Optionally set the traffic split (weights) at the same time. The SDK records exposures automatically; conversions come from the app's track(metric) calls.",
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
        "Your org's AI & agents settings: what agents may do (create, archive, toggle, roll out, change targeting), in which environments, when a person must approve, the largest rollout step and daily change cap, and notes for agents that the org's admins wrote.",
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
    "schedule_flag_change",
    {
      description:
        "Schedule a flag change to run later instead of now: turn on/off, set a rollout, or add/remove a targeting rule at a set time (e.g. launch at 9 AM Eastern Tuesday). " +
        "runAt must be ISO-8601 with a zone (2026-12-22T14:00:00Z or 2026-12-22T09:00:00-05:00). The change is checked now and applied to the flag as it is at run time. " +
        "Protected environments return pending_approval: a human approves it once, then it runs on time. Pro plan and up.",
      inputSchema: {
        project,
        environment: env,
        flag: z.string(),
        runAt: z.string().describe("When to run it: ISO-8601 with Z or an offset. Convert the user's local time yourself."),
        timezone: z.string().optional().describe("IANA zone the user means, e.g. America/New_York (display only)"),
        action: z.enum(["turn_on", "turn_off", "rollout", "upsert_rule", "delete_rule"]),
        percentage: z.number().min(0).max(100).optional().describe("rollout: % of contexts that get 'on' (boolean flags)"),
        weights: z.record(z.string(), z.number()).optional().describe("rollout: multivariate weights"),
        variation: z.string().optional().describe("rollout: serve one variation to everyone"),
        rule: z.object({ id: z.string(), description: z.string().optional(), clauses: z.array(z.any()), serve: z.any() }).optional().describe("upsert_rule: the rule, same shape as upsert_targeting_rule"),
        ruleId: z.string().optional().describe("delete_rule: the rule id"),
        reason: z.string().describe("Why — recorded in the audit log"),
      },
    },
    wrap(async ({ project: p, environment: e, flag, runAt, timezone, action, percentage, weights, variation, rule, ruleId, reason }: any) => {
      const change =
        action === "turn_on" || action === "turn_off" ? { type: "toggle", enabled: action === "turn_on" }
        : action === "rollout" ? { type: "rollout", percentage, weights, variation }
        : action === "upsert_rule" ? { type: "rule.upsert", rule }
        : { type: "rule.delete", ruleId };
      const r = await api(p, e).scheduleChange(flag, change, runAt, { env: e, reason, timezone });
      return ok(r, r.status === "pending_approval" ? `Scheduled change ${r.scheduledChange.id} needs a human's approval before it can run. Tell the user.` : `Scheduled change ${r.scheduledChange.id}. Tell the user when it runs, in their local time.`);
    }),
  );

  server.registerTool(
    "list_scheduled_changes",
    {
      description: "Flag changes scheduled to run later (upcoming), or ones that already ran, failed or were canceled (history). Times are epoch ms / ISO in UTC.",
      inputSchema: { project, environment: z.string().optional(), flag: z.string().optional(), status: z.enum(["upcoming", "history", "all", "pending_approval", "failed"]).default("upcoming") },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ project: p, environment: e, flag, status }: any) => ok(await api(p).scheduledChanges({ status, flag, environment: e }))),
  );

  server.registerTool(
    "cancel_scheduled_change",
    { description: "Cancel a scheduled flag change that hasn't run yet.", inputSchema: { project, id: z.string().describe("Scheduled change id, sch_…") } },
    wrap(async ({ project: p, id }: any) => ok(await api(p).cancelScheduledChange(id))),
  );

  server.registerTool(
    "get_audit_log",
    { description: "Recent changes: who (human or which agent) changed what, and why.", inputSchema: { project, limit: z.number().default(20) }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p, limit }: any) => ok(await api(p).audit(limit))),
  );

  // Segments (ROL-349)
  server.registerTool(
    "list_segments",
    { description: "List an environment's segments (reusable groups of users for targeting) and the flags that use each.", inputSchema: { project, environment: env }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p, environment: e }: any) => ok(await api(p, e).segments(e))),
  );

  server.registerTool(
    "upsert_segment",
    {
      description: "Create or replace a segment in one environment. A context is in it when its key is in `included`, or when its key isn't in `excluded` and any rule matches (all of a rule's clauses must match). Use it from flag rules with a clause {attribute:\"segment\", op:\"inSegment\", values:[key]}. Replacing clears fields you leave out, so read the current segment first.",
      inputSchema: {
        project,
        environment: env,
        key: z.string().describe("Segment key, lowercase kebab-case, e.g. beta-testers"),
        name: z.string().optional(),
        description: z.string().optional(),
        included: z.array(z.string()).optional().describe("Context keys always in the segment"),
        excluded: z.array(z.string()).optional().describe("Context keys never in it (unless also included)"),
        rules: z.array(z.object({ clauses: z.array(SegmentClauseShape).min(1) })).optional(),
        reason: z.string(),
      },
    },
    wrap(async ({ project: p, environment: e, key, ...seg }: any) => ok(await api(p, e).putSegment(key, seg, e))),
  );

  server.registerTool(
    "delete_segment",
    { description: "Delete a segment. Refused (409) while any flag's targeting uses it; remove it from those rules first.", inputSchema: { project, environment: env, key: z.string(), reason: z.string() }, annotations: { destructiveHint: true } },
    wrap(async ({ project: p, environment: e, key, reason }: any) => ok(await api(p, e).deleteSegment(key, e, reason))),
  );

  // Flag groups (ROL-589)
  server.registerTool(
    "list_flag_groups",
    { description: "List flag groups: the flags in each, and whether its kill switch is on in each environment (killed, by whom and why).", inputSchema: { project }, annotations: { readOnlyHint: true } },
    wrap(async ({ project: p }: any) => ok(await api(p).flagGroups())),
  );

  server.registerTool(
    "upsert_flag_group",
    {
      description:
        "Create a flag group, or update one: rename it, add flags, take flags out. A flag is in one group at most, so adding it here moves it from its old group. Flags keep their own settings. Refused (409) for flags whose group is switched off. Pro plan and up.",
      inputSchema: {
        project,
        key: z.string().describe("Lowercase kebab-case. Use the prefix its flags share: checkout for checkout.one-page and checkout.express-pay"),
        name: z.string().optional().describe("Shown in the dashboard, e.g. Checkout"),
        description: z.string().optional(),
        addFlags: z.array(z.string()).optional().describe("Flag keys to put in the group"),
        removeFlags: z.array(z.string()).optional().describe("Flag keys to take out of it"),
      },
    },
    wrap(async ({ project: p, key, addFlags, removeFlags, ...rest }: any) => {
      const a = api(p);
      const exists = await a.flagGroup(key).then(() => true, (e) => (e instanceof ApiError && e.status === 404 ? false : Promise.reject(e)));
      if (exists) return ok(await a.updateFlagGroup(key, { ...rest, addFlags, removeFlags }), `Updated group "${key}".`);
      return ok(await a.createFlagGroup({ key, ...rest, flags: addFlags }), `Created group "${key}".`);
    }),
  );

  server.registerTool(
    "delete_flag_group",
    { description: "Delete a flag group. Its flags stay, with their settings, and just stop being grouped. Refused (409) while the group is switched off anywhere.", inputSchema: { project, key: z.string() }, annotations: { destructiveHint: true } },
    wrap(async ({ project: p, key }: any) => ok(await api(p).deleteFlagGroup(key))),
  );

  server.registerTool(
    "kill_flag_group",
    {
      description:
        "Emergency: a flag group's kill switch. Every flag in the group serves its off variation in one environment, at once and without approval, until the group is turned back on. Flags outside the group aren't touched. Run it with dryRun: true first, show the user which flags would turn off, and run it for real only after they confirm.",
      inputSchema: {
        project,
        environment: z.string().describe("Environment key, e.g. production"),
        key: z.string().describe("Group key"),
        reason: z.string().min(1).describe("Required: why, e.g. the incident"),
        dryRun: z.boolean().optional().describe("Only list what would be turned off"),
      },
    },
    wrap(async ({ project: p, environment: e, key, ...input }: any) => ok(await api(p, e).killFlagGroup(key, input, e))),
  );

  server.registerTool(
    "restore_flag_group",
    {
      description:
        "Turn a switched-off flag group back on in one environment. Each flag goes back to exactly what its own settings say. In protected environments a person has to do this in the dashboard. dryRun: true lists the flags that would come back on.",
      inputSchema: { project, environment: z.string().describe("Environment key, e.g. production"), key: z.string().describe("Group key"), reason: z.string().optional(), dryRun: z.boolean().optional() },
    },
    wrap(async ({ project: p, environment: e, key, ...input }: any) => ok(await api(p, e).restoreFlagGroup(key, input, e))),
  );

  if (opts.products?.includes("vigil")) registerVigilTools(server, { api, wrap, ok });
  if (opts.products?.includes("airlock")) registerAirlockTools(server, { api, wrap, ok });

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
