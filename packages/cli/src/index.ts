#!/usr/bin/env node
import { parseArgs } from "node:util";
import { Api, ApiError } from "./api.js";
import { loadConfig, saveUserConfig } from "./config.js";
import { ALL_TARGETS, initRepo, type AgentTarget } from "./init.js";
import { runMcp } from "./mcp.js";
import { VERSION } from "./tools.js";
import { scanReport } from "./scan.js";
import { detectProjects, detectSummary } from "./detect.js";
import { browserLogin } from "./login.js";

/** The API sends times in UTC; people read them in this machine's local time ("2026-12-12 09:41"). */
function localStamp(ms: number, seconds = false): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${seconds ? ":" + p(d.getSeconds()) : ""}`;
}

const HELP = `rolloutlab — feature flags, rollouts and experiments from your terminal (or your agent)

Usage: rolloutlab <command> [options]

Setup
  login [--url <u>]                      Sign in through your browser (saves a CLI token and an agent token)
  login --token <t> [--url <u>]          Save an existing API token instead
  init --project <p> [--agents a,b]      Wire this repo for agents (${ALL_TARGETS.join(", ")})
  detect [dir]                           Find the projects in this repo and the SDK each one needs (works offline)
  mcp                                    Run the MCP server over stdio (used by agents)
  whoami                                 Show actor, plan and usage
  version                                Print the CLI version (also --version, -v)

Flags
  flags ls [--q <text>] [--tag <t>]
  flags get <key>
  flags create <key> [--description d] [--tags a,b] [--permanent] [--kind boolean|string|number|json] [--variations '{"a":1,"b":2}']
  flags history <key>                    Who changed it, when, where and why
  flags stats <key> [--days 30]          How many times it was served
  flags tag <key> <tag,tag>              Replace a flag's tags
  flags permanent <key> | flags temporary <key>
  flags on|off <key> [--env e] [--reason r]
  flags rollout <key> <percent|variation> [--env e] [--weights '{"control":50,"b":50}'] [--reason r]
  flags explain '{"key":"user-1","plan":"pro"}' [--env e]
  flags stale [--days 14]
  flags archive <key> | flags restore <key>
  scan [dir]                             Find flag references in code; list unknown and unreferenced flags

Experiments
  exp ls
  exp create <key> --flag <f> --metric <m> [--env production] [--weights '{"control":50,"b":50}']
  exp start|stop <key>
  exp results <key>

Tokens & keys
  tokens ls                              API tokens (secrets are never shown again)
  tokens create <name> [--agent] [--days 90]
  tokens create <name> --integration --project <p> --env <e,e> --actions toggle,rollout
                [--tag t | --flags a,b] [--apply-protected] [--days 90]
                                         For your own backend: only these flags, environments and actions
  tokens revoke <id>
  keys <env>                             Show an environment's SDK keys
  keys rotate <env> [--key server|client|both] [--grace-hours 24]

Reports & settings
  insights                               Flag counts, age, tags, most/never served
  settings --require-reason true|false   Require a comment on flag changes
  settings --require-reason-envs production,int|all  Which environments need a comment (default all)
  settings --production-banner true|false  Show the dashboard's production warning (admins)

Your data
  export [-o file]                       Download the org's data as JSON (owners and admins)
  export --events [-o file]              Download raw SDK events as NDJSON, one event per line
  export prompt                          Print the AI migration prompt that explains the export format
  privacy lookup <contextKey>            What we hold for one end user of your app [--project p to limit]
  privacy export <contextKey> [-o file]  Everything for that end user, as JSON
  privacy erase <contextKey> [--keep-targeting] [--yes]
                                         Erase it. Asks you to retype the key unless --yes

Guardrails
  approvals                              List pending agent change requests
  approve <id> | reject <id>
  audit [--limit 20]

Global: --project <p> --env <e> --url <u> --json
Env:    ROLLOUTLAB_TOKEN ROLLOUTLAB_URL ROLLOUTLAB_PROJECT ROLLOUTLAB_ENVIRONMENT
`;

/** One line for what an integration token can do. */
const scopeText = (s: any) =>
  `${s.project}/${s.environments.join(",")}, ${s.flags ? s.flags.join(",") : s.tag ? `tag ${s.tag}` : "all flags"}, ${s.actions.join("+")}${s.protectedMode === "apply" ? ", applies to protected environments" : ""}`;

async function main() {
  const { values: o, positionals: pos } = parseArgs({
    allowPositionals: true,
    options: {
      token: { type: "string" },
      url: { type: "string" },
      project: { type: "string", short: "p" },
      env: { type: "string", short: "e" },
      agents: { type: "string" },
      description: { type: "string", short: "d" },
      kind: { type: "string" },
      variations: { type: "string" },
      weights: { type: "string" },
      reason: { type: "string", short: "r" },
      flag: { type: "string" },
      metric: { type: "string" },
      hypothesis: { type: "string" },
      q: { type: "string" },
      tag: { type: "string" },
      days: { type: "string" },
      limit: { type: "string" },
      tags: { type: "string" },
      permanent: { type: "boolean" },
      "require-reason": { type: "string" },
      "require-reason-envs": { type: "string" },
      "production-banner": { type: "string" },
      agent: { type: "boolean" },
      integration: { type: "boolean" },
      actions: { type: "string" },
      flags: { type: "string" },
      "apply-protected": { type: "boolean" },
      key: { type: "string" },
      "grace-hours": { type: "string" },
      json: { type: "boolean" },
      output: { type: "string", short: "o" },
      events: { type: "boolean" },
      "keep-targeting": { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [cmd, sub, ...rest] = pos;
  if (o.version || cmd === "version") return void console.log(VERSION);
  if (!cmd || o.help || cmd === "help") return void console.log(HELP);

  if (cmd === "mcp") return runMcp();
  if (cmd === "detect") {
    const projects = detectProjects(sub ?? ".");
    return void console.log(o.json ? JSON.stringify(projects, null, 2) : detectSummary(projects));
  }

  const cfg = loadConfig({ url: o.url, token: o.token, project: o.project, environment: o.env });
  const api = new Api(cfg);
  const out = (data: unknown, human?: () => void) => (o.json || !human ? console.log(JSON.stringify(data, null, 2)) : human());
  const parseJson = (s: string | undefined, what: string) => {
    if (!s) return undefined;
    try {
      return JSON.parse(s);
    } catch {
      throw new Error(`--${what} must be valid JSON`);
    }
  };

  switch (cmd) {
    case "login": {
      if (!o.token) {
        const r = await browserLogin(cfg.url);
        const p = saveUserConfig({ token: r.token, agentToken: r.agentToken, org: r.org, ...(o.url ? { url: o.url } : {}) });
        const me = await new Api(loadConfig({ token: r.token, url: o.url })).me();
        console.log(`Signed in as ${me.user?.email ?? me.actor.name} (${me.org.name}, ${me.plan.name} plan). Saved to ${p}`);
        console.log("Agents using the MCP server get a separate agent token: production changes need your approval.");
        return;
      }
      const p = saveUserConfig({ token: o.token, ...(o.url ? { url: o.url } : {}) });
      const me = await new Api(loadConfig({ token: o.token, url: o.url })).me();
      return console.log(`Logged in as ${me.actor.name} (${me.actor.kind}, ${me.plan.name} plan). Saved to ${p}`);
    }
    case "init": {
      const project = o.project ?? cfg.project;
      if (!project) throw new Error("--project is required");
      const targets = (o.agents?.split(",").map((s) => s.trim()) as AgentTarget[] | undefined) ?? ALL_TARGETS;
      const files = initRepo(process.cwd(), { project, environment: o.env, url: o.url, targets });
      console.log(`Configured Rollout Lab for project "${project}":\n${files.map((f) => `  ✓ ${f}`).join("\n")}`);
      console.log(`\nAgents read the token from ROLLOUTLAB_TOKEN or ~/.config/rolloutlab/config.json — nothing secret was written to the repo.`);
      console.log(`\nNext, install the SDK for each project found here:\n${detectSummary(detectProjects(process.cwd()))}`);
      return;
    }
    case "whoami": {
      const [me, usage] = await Promise.all([api.me(), api.usage()]);
      return out({ ...me, usage }, () =>
        console.log(`${me.actor.name} (${me.actor.kind}) · ${me.plan.name} plan · ${usage.monthlyActiveContexts.toLocaleString()} monthly active users${usage.includedMAC ? ` of ${usage.includedMAC.toLocaleString()}` : ""}`),
      );
    }
    case "flags": {
      switch (sub) {
        case "ls":
        case "list": {
          const flags = await api.flags({ q: o.q, tag: o.tag });
          return out(flags, () => {
            if (!flags.length) return console.log("No flags yet. Create one: rolloutlab flags create my-feature");
            for (const f of flags) {
              const envs = Object.entries(f.environments as Record<string, any>)
                .map(([k, v]) => {
                  const s = !v.enabled ? "off" : "variation" in v.fallthrough ? v.fallthrough.variation : v.fallthrough.rollout.map((w: any) => `${w.variation}:${Math.round(w.weight / 1000)}%`).join("/");
                  return `${k}=${s}${v.rules?.length ? `+${v.rules.length}r` : ""}`;
                })
                .join("  ");
              console.log(`${f.key.padEnd(32)} ${envs}`);
            }
          });
        }
        case "get":
          return out(await api.flag(need(rest[0], "flag key")));
        case "create": {
          const variations = parseJson(o.variations, "variations") as Record<string, unknown> | undefined;
          const f = await api.createFlag({
            key: need(rest[0], "flag key"),
            description: o.description,
            tags: o.tags?.split(",").map((t) => t.trim()).filter(Boolean),
            ...(o.permanent ? { permanent: true } : {}),
            kind: o.kind ?? (variations ? inferKind(Object.values(variations)[0]) : "boolean"),
            variations: variations && Object.entries(variations).map(([key, value]) => ({ key, value })),
          });
          return out(f, () => console.log(`Created ${f.key} (off everywhere). Next: rolloutlab flags rollout ${f.key} 100 --env development`));
        }
        case "on":
        case "off": {
          const r = await api.toggle(need(rest[0], "flag key"), sub === "on", o.env, o.reason);
          return out(r, () => report(r));
        }
        case "rollout": {
          const key = need(rest[0], "flag key");
          const arg = rest[1];
          const weights = parseJson(o.weights, "weights");
          const body: Record<string, unknown> = { reason: o.reason };
          if (weights) body.weights = weights;
          else if (arg && /^\d+(\.\d+)?%?$/.test(arg)) body.percentage = Number(arg.replace("%", ""));
          else if (arg) body.variation = arg;
          else throw new Error("give a percentage, a variation, or --weights");
          const r = await api.rollout(key, body, o.env);
          return out(r, () => report(r));
        }
        case "explain":
          return out(await api.explain(parseJson(need(rest[0], "context JSON"), "context"), o.env));
        case "stale": {
          const s = await api.staleFlags(o.days ? Number(o.days) : undefined);
          return out(s, () => {
            if (!s.length) return console.log("No stale flags. Nice.");
            for (const f of s) console.log(`${f.flag}\n  ${f.reasons.join("; ")}\n  → ${f.suggestion}`);
          });
        }
        case "archive":
          return out(await api.archiveFlag(need(rest[0], "flag key")));
        case "restore":
          return out(await api.restoreFlag(need(rest[0], "flag key")));
        case "history": {
          const h = await api.history(need(rest[0], "flag key"), o.limit ? Number(o.limit) : 30);
          return out(h, () => {
            if (!h.length) return console.log("No changes yet.");
            for (const e of h) {
              const when = localStamp(e.at);
              const st = e.state ? ` → ${e.state.enabled ? "on" : "off"}${typeof e.state.serving === "string" ? ` (${e.state.serving})` : " (rollout)"}` : "";
              console.log(`${when}  ${e.actor.padEnd(24)} ${e.action.padEnd(20)} ${(e.environment ?? "").padEnd(12)}${st}${e.comment ? `  “${e.comment}”` : ""}`);
            }
          });
        }
        case "stats": {
          const st = await api.stats(need(rest[0], "flag key"), o.days ? Number(o.days) : 30);
          return out(st, () => {
            console.log(`${st.flag}: ${st.served.total.toLocaleString()} serves in ${st.windowDays} days · ${st.ageDays} days old · ${st.permanent ? "permanent" : "temporary"}`);
            for (const [env, e] of Object.entries(st.served.byEnvironment as Record<string, any>)) {
              console.log(`  ${env.padEnd(14)} ${String(e.total).padStart(10)}  ${Object.entries(e.byVariation).map(([v, n]) => `${v}=${n}`).join("  ")}`);
            }
          });
        }
        case "tag":
          return out(await api.updateFlag(need(rest[0], "flag key"), { tags: need(rest[1], "tags").split(",").map((t) => t.trim()).filter(Boolean) }));
        case "permanent":
        case "temporary":
          return out(await api.updateFlag(need(rest[0], "flag key"), { permanent: sub === "permanent" }));
        default:
          throw new Error(`unknown flags command "${sub ?? ""}" — try rolloutlab --help`);
      }
    }
    case "scan": {
      const r = scanReport(sub ?? ".", await api.flags());
      return out(r, () => {
        const by = new Map<string, number>();
        for (const ref of r.references) by.set(ref.flag, (by.get(ref.flag) ?? 0) + 1);
        console.log(`Referenced flags (${by.size}):`);
        for (const [k, n] of by) console.log(`  ${k}  ${n} reference${n === 1 ? "" : "s"}`);
        if (r.unknownInCode.length) console.log(`\nIn code but not in Rollout Lab:\n  ${r.unknownInCode.join("\n  ")}`);
        if (r.unreferenced.length) console.log(`\nNot referenced in this repo (archive candidates):\n  ${r.unreferenced.join("\n  ")}`);
      });
    }
    case "exp": {
      switch (sub) {
        case "ls":
          return out(await api.experiments());
        case "create":
          return out(
            await api.createExperiment({
              key: need(rest[0], "experiment key"),
              flag: need(o.flag, "--flag"),
              metric: need(o.metric, "--metric"),
              environment: o.env ?? "production",
              hypothesis: o.hypothesis,
              weights: parseJson(o.weights, "weights"),
            }),
          );
        case "start":
        case "stop":
          return out(await api.experimentAction(need(rest[0], "experiment key"), sub));
        case "results": {
          const r = await api.results(need(rest[0], "experiment key"));
          return out(r, () => {
            console.log(r.summary + "\n");
            for (const v of r.variants) {
              console.log(
                `${v.variation.padEnd(16)} ${String(v.exposures).padStart(7)} exp  ${String(v.conversions).padStart(6)} conv  ${(v.rate * 100).toFixed(2).padStart(6)}%` +
                  (v.lift !== null ? `  lift ${(v.lift * 100).toFixed(1)}%  p=${v.pValue.toFixed(4)}  P(beat)=${(v.chanceToBeatControl * 100).toFixed(1)}%` : "  (control)"),
              );
            }
          });
        }
        default:
          throw new Error(`unknown exp command "${sub ?? ""}"`);
      }
    }
    case "tokens": {
      if (sub === "ls" || !sub) {
        const ts = await api.tokens();
        return out(ts, () => {
          for (const t of ts) {
            const when = (n: number | null) => (n ? new Date(n).toISOString().slice(0, 10) : "never");
            console.log(`${t.id.padEnd(16)} ${t.status.padEnd(8)} ${t.kind.padEnd(11)} ${t.prefix.padEnd(14)} ${t.name}  · last used ${when(t.lastUsedAt)}${t.expiresAt ? ` · expires ${when(t.expiresAt)}` : ""}${t.scope ? ` · ${scopeText(t.scope)}` : ""}`);
          }
        });
      }
      if (sub === "create") {
        const name = need(rest[0], "token name");
        const days = o.days ? Number(o.days) : undefined;
        const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
        if (o.integration && o.agent) throw new Error("use --integration or --agent, not both");
        if (!o.integration && (o.actions !== undefined || o.flags !== undefined || o.tag !== undefined || o["apply-protected"])) throw new Error("--actions, --flags, --tag and --apply-protected need --integration");
        // --env is spelled out on purpose: the default environment from config shouldn't decide what a token can change
        const r = o.integration
          ? await api.createToken(name, "integration", days, {
              project: need(cfg.project, "--project"),
              environments: list(need(o.env, "--env")),
              actions: list(need(o.actions, "--actions (read, toggle, rollout)")),
              ...(o.flags !== undefined ? { flags: list(o.flags) } : {}),
              ...(o.tag !== undefined ? { tag: o.tag } : {}),
              protectedMode: o["apply-protected"] ? "apply" : "change_request",
            })
          : await api.createToken(name, o.agent ? "agent" : "human", days);
        return out(r, () => console.log(`${r.kind} token "${r.name}" created${r.expiresAt ? `, expires ${new Date(r.expiresAt).toISOString().slice(0, 10)}` : ""}${r.scope ? ` (${scopeText(r.scope)})` : ""}:\n\n  ${r.token}\n\nStore it now; it won't be shown again.`));
      }
      if (sub === "revoke") return out(await api.revokeToken(need(rest[0], "token id")), () => console.log(`Revoked ${rest[0]}.`));
      throw new Error(`unknown tokens command "${sub}"`);
    }
    case "keys": {
      if (sub === "rotate") {
        const env = need(rest[0], "environment");
        const which = (o.key ?? "both") as "server" | "client" | "both";
        const r = await api.rotateKeys(env, which, o["grace-hours"] ? Number(o["grace-hours"]) : 24);
        return out(r, () => console.log(`New ${env} keys:\n  server  ${r.serverKey}\n  client  ${r.clientKey}\nOld ${which === "both" ? "keys keep" : `${which} key keeps`} working until ${r.oldKeysValidUntil}. Update your apps before then.`));
      }
      const p = await api.getProject();
      const env = sub ? p.environments.filter((e: any) => e.key === sub) : p.environments;
      return out(env, () => {
        for (const e of env) console.log(`${e.key.padEnd(14)}${e.protected ? " (protected)" : ""}\n  server  ${e.serverKey}\n  client  ${e.clientKey}`);
      });
    }
    case "insights": {
      const i = await api.insights();
      return out(i, () => {
        console.log(`${i.totals.active} active flags (${i.totals.permanent} permanent, ${i.totals.temporary} temporary), ${i.totals.archived} archived · average age ${i.averageAgeDays} days`);
        console.log(`Age: ${Object.entries(i.ageBuckets).map(([k, v]) => `${k} ${v}`).join("  ")}`);
        console.log(`By tag: ${Object.entries(i.byTag as Record<string, any>).map(([t, b]) => `${t} ${b.flags}`).join("  ")}`);
        if (i.oldestTemporary.length) console.log(`Oldest temporary: ${i.oldestTemporary.slice(0, 5).map((f: any) => `${f.flag} (${f.ageDays}d)`).join(", ")}`);
        if (i.neverServed30d.length) console.log(`Not served in 30 days: ${i.neverServed30d.join(", ")}`);
      });
    }
    case "settings": {
      const patch: Record<string, unknown> = {};
      if (o["require-reason"] !== undefined) patch.requireReason = o["require-reason"] === "true";
      // --require-reason-envs production,int  (or "all" for every environment)
      const re = o["require-reason-envs"];
      if (re !== undefined) patch.requireReasonEnvironments = String(re) === "all" ? null : String(re).split(",").map((k) => k.trim()).filter(Boolean);
      if (o["production-banner"] !== undefined) patch.productionBanner = o["production-banner"] === "true";
      if (!Object.keys(patch).length) return out(await api.getProject());
      return out(await api.projectSettings(patch));
    }
    case "approvals": {
      const crs = await api.changeRequests();
      return out(crs, () => {
        if (!crs.length) return console.log("No pending change requests.");
        for (const c of crs) console.log(`${c.id}  ${c.flag_key}  by ${c.actor}  — ${c.reason || "(no reason)"}`);
      });
    }
    case "approve":
    case "reject":
      return out(await api.review(need(sub, "change request id"), cmd));
    case "audit": {
      const a = await api.audit(o.limit ? Number(o.limit) : 20);
      return out(a, () => {
        for (const e of a) console.log(`${localStamp(e.ts, true)}  ${e.actor.padEnd(28)} ${e.action.padEnd(22)} ${e.target ?? ""}${e.detail?.reason ? `  — ${e.detail.reason}` : ""}`);
      });
    }
    case "export": {
      if (sub === "prompt") return void process.stdout.write((await api.migrationPrompt()) + "\n");
      if (sub) throw new Error(`unknown export command "${sub}" — try rolloutlab export, export --events or export prompt`);
      if (o.events) {
        const file = o.output ?? `rolloutlab-events-${new Date().toISOString().slice(0, 10)}.ndjson`;
        const { createWriteStream } = await import("node:fs");
        const w = createWriteStream(file);
        let after: string | null | undefined, n = 0;
        do {
          const page = await api.exportEvents(after ?? undefined, 10_000);
          for (const e of page.events) w.write(JSON.stringify(e) + "\n");
          n += page.events.length;
          after = page.next;
        } while (after);
        await new Promise<void>((ok, fail) => w.end((e?: Error | null) => (e ? fail(e) : ok())));
        return console.error(`✓ ${n} events written to ${file}`);
      }
      const data = await api.exportOrg();
      const { writeFileSync } = await import("node:fs");
      const file = o.output ?? `rolloutlab-export-${data.org.key}-${new Date().toISOString().slice(0, 10)}.json`;
      writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
      const flags = data.projects.reduce((s: number, p: any) => s + p.flags.length, 0);
      return console.error(`✓ ${data.projects.length} projects and ${flags} flags written to ${file}. Give it to your AI tool with: rolloutlab export prompt`);
    }
    case "privacy": {
      const key = need(rest[0], "context key");
      switch (sub) {
        case "lookup": {
          const r = await api.privacyLookup(key, o.project);
          return out(r, () => {
            if (!r.found) return console.log(`Nothing stored for "${key}".`);
            for (const e of r.events) console.log(`events      ${e.project}/${e.environment}  ${e.type} ×${e.count}  ${new Date(e.firstAt).toISOString().slice(0, 10)} → ${new Date(e.lastAt).toISOString().slice(0, 10)}`);
            if (r.activeMonths.length) console.log(`active      ${[...new Set(r.activeMonths.map((m: any) => m.month))].join(", ")}`);
            for (const g of r.guideStates) console.log(`guide state ${g.project}/${g.environment}  ${g.guide}`);
            for (const t of r.targeting) console.log(`targeting   ${t.project}/${t.environment}  ${t.flag}  ${t.kind === "target" ? `individual target → ${t.variation}` : `rule ${t.rule}`}`);
            if (r.history.auditEntries || r.history.changeRequests) console.log(`history     ${r.history.auditEntries} audit entries, ${r.history.changeRequests} change requests mention it`);
          });
        }
        case "export": {
          const r = await api.privacyExport(key, o.project);
          if (!o.output) return console.log(JSON.stringify(r, null, 2));
          const { writeFileSync } = await import("node:fs");
          writeFileSync(o.output, JSON.stringify(r, null, 2) + "\n");
          return console.error(`✓ written to ${o.output}`);
        }
        case "erase": {
          if (!o.yes) {
            if (!process.stdin.isTTY) throw new Error("erasing can't be undone: pass --yes to confirm when not running interactively");
            const { createInterface } = await import("node:readline/promises");
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            const typed = await rl.question(`This permanently erases everything stored for "${key}"${o.project ? ` in ${o.project}` : ""}. Type the context key to confirm: `);
            rl.close();
            if (typed !== key) throw new Error("the key didn't match; nothing was erased");
          }
          const r = await api.privacyErase(key, { removeFromTargeting: !o["keep-targeting"], project: o.project });
          return out(r, () => {
            console.log(`✓ Erased ${r.context}: ${r.events} events, ${r.guideStates} guide states, ${r.activeMonths} monthly activity rows, ${r.targeting} targeting entries, ${r.auditEntries} audit entries, ${r.changeRequests} change requests`);
            for (const f of r.flagsChanged) console.log(`  removed from ${f.project}/${f.environment} ${f.flag}`);
            console.log(r.note);
          });
        }
        default:
          throw new Error(`unknown privacy command "${sub ?? ""}" — use lookup, export or erase`);
      }
    }
    default:
      throw new Error(`unknown command "${cmd}" — try rolloutlab --help`);
  }
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === "") throw new Error(`missing ${what}`);
  return v;
}

function inferKind(v: unknown) {
  return typeof v === "boolean" ? "boolean" : typeof v === "number" ? "number" : typeof v === "string" ? "string" : "json";
}

function report(r: any) {
  if (r.status === "pending_approval") console.log(`⏳ ${r.message}`);
  else console.log(`✓ ${r.flag} in ${r.environment}: ${r.config.enabled ? "on" : "off"}, serving ${"variation" in r.config.fallthrough ? r.config.fallthrough.variation : r.config.fallthrough.rollout.map((w: any) => `${w.variation} ${w.weight / 1000}%`).join(" / ")} (v${r.config.version})`);
}

main().catch((e) => {
  if (e instanceof ApiError) console.error(`error ${e.status}: ${e.message}`);
  else console.error(`error: ${(e as Error).message}`);
  process.exit(1);
});
