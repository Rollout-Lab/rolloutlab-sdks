import { parseAt } from "./at.js";
import type { Api } from "./api.js";

/** The CLI's commands for the products in beta (ROL-622): `rolloutlab vigil …` and `rolloutlab airlock …`. */
export const PRODUCT_HELP = `Vigil: monitoring (beta, needs access)
  vigil                                  What needs attention: firing alerts, checks that are down, top errors
  vigil logs [--service s] [--level error] [--q text] [--hours 24] [--limit 50]
  vigil errors [--status open|resolved|ignored|all] [--service s] [--q text]
  vigil errors get|resolve|ignore|reopen <id>
  vigil alerts                           What fired and recovered
  vigil ack <rule id>                    "I'm on it": no more reminders for what this rule is firing about
  vigil checks                           vigil checks pause|resume|delete <id>
  vigil checks add <name> <https://… or host:port> [--contains text] [--every 60]
  vigil rules                            vigil rules on|off|delete <id>
  vigil rules mute <id> <minutes>        0 turns it back on
  vigil channels                         vigil channels test <id>. Add channels and rules in the dashboard

Airlock: sign-in for your app's users (beta, needs access)
  airlock                                Settings, client id and how many people use it
  airlock setup <name>                   Turn it on for the environment. <name> is your app's name
  airlock set [--name n] [--access open|invite|closed] [--sign-in true|false] [--session-days 30] [--return-urls a,b]
  airlock users [--q text] [--limit 50]  airlock users get|block|unblock|sign-out <id>
  airlock invites                        airlock invites add <email,email> | delete <id>
  airlock invites code <CODE> [--max 100] [--expires time]
  airlock offers                         airlock offers on|off <id> | give <id> <email>
  airlock keys                           airlock keys create <name> | revoke <id>
  airlock activity                       The latest sign-ins and changes
`;

export interface Io {
  api: Api;
  o: Record<string, string | boolean | undefined>;
  out: (data: unknown, human?: () => void) => void;
  need: <T>(v: T | undefined, what: string) => T;
  stamp: (ms: number) => string;
}

const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
/** Log text can hold anything, so nothing in it may move the cursor or recolor the terminal. */
export const plain = (s: unknown) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
const line1 = (s: unknown, max = 160) => { const t = plain(s).split("\n")[0]!; return t.length > max ? t.slice(0, max - 1) + "…" : t; };
const num = (v: unknown, what: string) => {
  const n = Number(v);
  if (v === undefined || v === "" || !Number.isInteger(n) || n < 0) throw new Error(`${what} must be a whole number`);
  return n;
};
const str = (v: string | boolean | undefined) => (typeof v === "string" ? v : undefined);
const optNum = (v: string | boolean | undefined, what: string) => (v === undefined ? undefined : num(v, what));

export async function vigilCommand({ api, o, out, need, stamp }: Io, sub: string | undefined, rest: string[]) {
  const id = (what: string, i = 1) => num(need(rest[i], `${what} id`), `${what} id`);
  const showLog = (l: any) => console.log(`${stamp(l.at)}  ${String(l.level).padEnd(8)} ${plain(l.service).padEnd(12)} ${line1(l.message)}`);
  switch (sub) {
    case undefined:
    case "status": {
      const v = await api.vigilOverview();
      return out(v, () => {
        console.log(v.firing.length ? `Firing (${v.firing.length}):` : "Nothing is firing.");
        for (const f of v.firing) console.log(`  ✗ ${plain(f.rule)}: ${line1(f.subject)}  since ${stamp(f.since)}  (rule ${f.ruleId})${f.ackedBy ? `  ${plain(f.ackedBy)} is on it` : ""}`);
        if (v.checks.length) console.log("\nChecks:");
        for (const c of v.checks) console.log(`  ${({ up: "✓", down: "✗" } as Record<string, string>)[c.status] ?? "·"} ${plain(c.name).padEnd(24)} ${c.status.padEnd(8)} ${c.uptime24h === null ? "" : `${c.uptime24h}% in 24 h`}${c.latencyMs === null ? "" : `  ${c.latencyMs} ms`}${c.status === "down" ? `  ${line1(c.detail)}` : ""}`);
        if (v.topErrors.length) console.log("\nTop errors in 24 hours:");
        for (const e of v.topErrors) console.log(`  ${String(e.id).padStart(5)}  ×${e.count}  ${plain(e.service)}: ${line1(e.title, 100)}`);
        if (!v.channels.some((c: any) => c.enabled && c.ready)) console.log("\nNo channel is set up, so nobody hears about alerts. Add one in the dashboard, under Vigil → Alerts.");
      });
    }
    case "logs": {
      const r = await api.vigilLogs({ service: str(o.service), level: str(o.level), q: str(o.q), hours: optNum(o.hours, "--hours"), limit: optNum(o.limit, "--limit") ?? 50 });
      return out(r, () => {
        if (!r.logs.length) return console.log("No lines match.");
        for (const l of [...r.logs].reverse()) showLog(l); // newest last, like tail
      });
    }
    case "errors": {
      const act = rest[0];
      if (!act || act === "ls") {
        const r = await api.vigilErrors({ status: str(o.status), service: str(o.service), q: str(o.q) });
        return out(r, () => {
          if (!r.issues.length) return console.log("No errors here. Nice.");
          for (const e of r.issues) console.log(`${String(e.id).padStart(5)}  ×${String(e.count).padEnd(6)} last ${stamp(e.lastSeen)}  ${plain(e.service)}: ${line1(e.title, 100)}${e.status === "open" ? "" : `  [${e.status}]`}`);
        });
      }
      if (act === "get") {
        const e = await api.vigilError(id("error"));
        return out(e, () => {
          console.log(`${plain(e.title)}\n${plain(e.service)} · ${e.level} · ${e.status} · ×${e.count} · first ${stamp(e.firstSeen)}, last ${stamp(e.lastSeen)}${e.users ? ` · ${e.users} people` : ""}${e.lastRelease ? ` · last in ${plain(e.lastRelease)}` : ""}`);
          const last = e.events[0];
          if (last) console.log(`\n${plain(last.message)}${last.attrs ? `\n\n${plain(JSON.stringify(last.attrs, null, 2))}` : ""}`);
          if (e.before.length) { console.log("\nJust before:"); for (const l of e.before.slice(-10)) showLog(l); }
        });
      }
      const status = ({ resolve: "resolved", ignore: "ignored", reopen: "open" } as const)[act as "resolve"];
      if (!status) throw new Error(`unknown vigil errors command "${act}" — use get, resolve, ignore or reopen`);
      const r = await api.vigilSetError(id("error"), status);
      return out(r, () => console.log(`✓ Error ${r.id} is ${r.status}.`));
    }
    case "alerts": {
      const r = await api.vigilAlerts();
      return out(r, () => {
        if (!r.length) return console.log("No alerts yet.");
        for (const a of r.slice(0, optNum(o.limit, "--limit") ?? 50)) console.log(`${stamp(a.at)}  ${a.state.padEnd(9)} ${plain(a.rule)}: ${line1(a.message)}${a.muted ? "  (muted)" : ""}`);
      });
    }
    case "ack": {
      const rule = id("rule", 0);
      const mine = (await api.vigilOverview()).firing.filter((f: any) => f.ruleId === rule);
      if (!mine.length) throw new Error(`rule ${rule} isn't firing`);
      for (const f of mine) await api.vigilAck(rule, f.key);
      return out({ acknowledged: mine.length }, () => console.log(`✓ You're on it. No more reminders about ${mine.map((f: any) => line1(f.subject)).join(", ")}.`));
    }
    case "checks": {
      const act = rest[0];
      if (!act || act === "ls") {
        const r = await api.vigilChecks();
        return out(r, () => {
          if (!r.length) return console.log("No checks yet. Add one: rolloutlab vigil checks add Website https://example.com");
          for (const c of r) console.log(`${String(c.id).padStart(4)}  ${plain(c.name).padEnd(24)} ${c.kind.padEnd(9)} every ${c.intervalSeconds} s  ${plain(c.config.url ?? c.config.dsn ?? `${c.config.host}:${c.config.port}`)}${c.enabled ? "" : "  [paused]"}`);
        });
      }
      if (act === "add") {
        const name = need(rest[1], "check name"), target = need(rest[2], "address");
        const tcp = /^([^/:\s]+):(\d+)$/.exec(target);
        const c = await api.vigilPatchCheck(undefined, { name, ...(tcp ? { host: tcp[1], port: Number(tcp[2]) } : { url: target }), contains: str(o.contains), intervalSeconds: optNum(o.every, "--every") });
        return out(c, () => console.log(`✓ Watching ${plain(c.name)} every ${c.intervalSeconds} seconds (check ${c.id}).`));
      }
      if (act === "pause" || act === "resume") {
        const c = await api.vigilPatchCheck(id("check"), { enabled: act === "resume" });
        return out(c, () => console.log(`✓ ${plain(c.name)} is ${c.enabled ? "on" : "paused"}.`));
      }
      if (act === "delete") { const c = await api.vigilDeleteCheck(id("check")); return out(c, () => console.log(`✓ Deleted ${plain(c.name)}.`)); }
      throw new Error(`unknown vigil checks command "${act}" — use add, pause, resume or delete`);
    }
    case "rules": {
      const act = rest[0];
      if (!act || act === "ls") {
        const r = await api.vigilRules();
        return out(r, () => { for (const x of r) console.log(`${String(x.id).padStart(4)}  ${plain(x.name).padEnd(28)} ${x.kind.padEnd(12)}${x.enabled ? "" : "  [off]"}${x.mutedUntil ? `  muted until ${stamp(x.mutedUntil)}` : ""}`); });
      }
      if (act === "on" || act === "off") { const r = await api.vigilPatchRule(id("rule"), { enabled: act === "on" }); return out(r, () => console.log(`✓ ${plain(r.name)} is ${act}.`)); }
      if (act === "mute") {
        const minutes = num(need(rest[2], "minutes"), "minutes");
        const r = await api.vigilMuteRule(id("rule"), minutes);
        return out(r, () => console.log(r.mutedUntil ? `✓ ${plain(r.name)} is muted until ${stamp(r.mutedUntil)}.` : `✓ ${plain(r.name)} isn't muted.`));
      }
      if (act === "delete") { const r = await api.vigilDeleteRule(id("rule")); return out(r, () => console.log(`✓ Deleted ${plain(r.name)}.`)); }
      throw new Error(`unknown vigil rules command "${act}" — use on, off, mute or delete`);
    }
    case "channels": {
      if (!rest[0] || rest[0] === "ls") {
        const r = await api.vigilChannels();
        return out(r, () => {
          if (!r.length) return console.log("No channels yet, so nobody hears about alerts. Add one in the dashboard, under Vigil → Alerts.");
          for (const c of r) console.log(`${String(c.id).padStart(4)}  ${plain(c.name).padEnd(24)} ${c.kind.padEnd(8)}${!c.enabled ? "  [off]" : !c.ready ? "  [not finished]" : c.lastOk === false ? `  last one failed${c.lastDetail ? `: ${line1(c.lastDetail)}` : ""}` : ""}`);
        });
      }
      if (rest[0] !== "test") throw new Error(`unknown vigil channels command "${rest[0]}" — use test, or the dashboard to add one`);
      const r = await api.vigilTestChannel(id("channel"));
      if (!r.ok && !o.json) throw new Error(`the test didn't arrive: ${line1(r.detail)}`);
      return out(r, () => console.log("✓ Sent. Check that it arrived."));
    }
    default:
      throw new Error(`unknown vigil command "${sub}" — try rolloutlab --help`);
  }
}

export async function airlockCommand({ api, o, out, need, stamp }: Io, sub: string | undefined, rest: string[]) {
  const when = (v: string | null | undefined) => (v ? stamp(Date.parse(v)) : "never");
  const show = (a: any) => {
    if (!a.setUp) return console.log("Sign-in isn't set up in this environment. Turn it on: rolloutlab airlock setup \"Your app\"");
    console.log(`${plain(a.name)} · sign-in ${a.signIn ? "on" : "OFF"} · ${({ open: "anyone can join", invite: "invite-only", closed: "no new accounts" } as Record<string, string>)[a.access]} · sessions last ${a.sessionDays} days`);
    console.log(`${a.users} people, ${a.monthlyActiveUsers} active this month${a.waitlist ? `, ${a.waitlist} on the waitlist` : ""}`);
    console.log(`\nClient id  ${a.clientId}\nIssuer     ${a.issuer}\nKeys       ${a.jwksUrl}\nSocial     ${a.providers.filter((p: any) => p.on).map((p: any) => p.name).join(", ") || "none"}\nReturn to  ${a.returnUrls.join(", ") || "none"}`);
  };
  switch (sub) {
    case undefined:
    case "status": { const a = await api.airlock(); return out(a, () => show(a)); }
    case "setup": { const a = await api.airlockSetUp(need(rest[0], "your app's name")); return out(a, () => { show(a); console.log("\nNext, a secret key for your backend: rolloutlab airlock keys create backend"); }); }
    case "set": {
      const signIn = str(o["sign-in"]);
      if (signIn !== undefined && signIn !== "true" && signIn !== "false") throw new Error("--sign-in is true or false");
      const patch = Object.fromEntries(Object.entries({
        name: str(o.name), access: str(o.access), signIn: signIn === undefined ? undefined : signIn === "true", sessionDays: optNum(o["session-days"], "--session-days"), returnUrls: str(o["return-urls"]) === undefined ? undefined : list(str(o["return-urls"])!),
      }).filter(([, v]) => v !== undefined));
      if (!Object.keys(patch).length) throw new Error("nothing to change: give --name, --access, --sign-in, --session-days or --return-urls");
      const a = await api.airlockUpdate(patch);
      return out(a, () => show(a));
    }
    case "users": {
      const act = rest[0];
      if (!act || act === "ls") {
        const r = await api.airlockUsers({ q: str(o.q), limit: optNum(o.limit, "--limit") });
        return out(r, () => {
          if (!r.users.length) return console.log("Nobody here yet.");
          for (const u of r.users) console.log(`${u.id}  ${plain(u.email).padEnd(32)} last sign-in ${when(u.lastSignInAt)}${u.blocked ? "  [blocked]" : ""}`);
          if (r.more) console.log("There are more. Narrow it with --q, or raise --limit (up to 100).");
        });
      }
      const user = need(rest[1], "user id");
      if (act === "get") return out(await api.airlockUser(user));
      if (act === "block" || act === "unblock") { const u = await api.airlockBlockUser(user, act === "block"); return out(u, () => console.log(`✓ ${plain(u.email)} is ${u.blocked ? "blocked and signed out" : "no longer blocked"}.`)); }
      if (act === "sign-out") { const r = await api.airlockSignOutUser(user); return out(r, () => console.log(`✓ Ended ${r.sessionsEnded} session${r.sessionsEnded === 1 ? "" : "s"}.`)); }
      throw new Error(`unknown airlock users command "${act}" — use get, block, unblock or sign-out. Deleting someone is in the dashboard`);
    }
    case "invites": {
      const act = rest[0];
      if (!act || act === "ls") {
        const r = await api.airlockInvites();
        return out(r, () => {
          for (const i of r.invites) console.log(`${i.id}  ${plain(i.email ?? i.code).padEnd(32)} used ${i.uses} of ${i.maxUses}${i.expiresAt ? `  expires ${when(i.expiresAt)}` : ""}${i.note ? `  ${line1(i.note)}` : ""}`);
          if (!r.invites.length) console.log("No invites.");
          if (r.waitlist?.length) console.log(`\nWaiting (${r.waitlist.length}): ${r.waitlist.map((w: any) => plain(w.email)).join(", ")}`);
        });
      }
      if (act === "add") { const r = await api.airlockInvite({ emails: list(need(rest[1], "email")) }); return out(r, () => console.log(`✓ ${r.created} invited${r.alreadyInvited ? `, ${r.alreadyInvited} already were` : ""}. They can sign in now. We don't email them, so let them know.`)); }
      if (act === "code") {
        const r = await api.airlockInvite({ code: need(rest[1], "code"), maxUses: optNum(o.max, "--max"), ...(str(o.expires) ? { expiresAt: parseAt(str(o.expires)!) } : {}) });
        return out(r, () => console.log(`✓ Invite code ${rest[1]!.toUpperCase()} works now.`));
      }
      if (act === "delete") return out(await api.airlockDeleteInvite(need(rest[1], "invite id")), () => console.log("✓ Deleted."));
      throw new Error(`unknown airlock invites command "${act}" — use add, code or delete`);
    }
    case "offers": {
      const act = rest[0];
      if (!act || act === "ls") {
        const r = await api.airlockOffers();
        return out(r, () => {
          if (!r.length) return console.log("No offers. Create one in the dashboard, under Airlock → Offers.");
          for (const f of r) console.log(`${f.id}  ${plain(f.name).padEnd(28)} ${f.status.padEnd(9)} claimed ${f.redeemed}${f.maxRedemptions ? ` of ${f.maxRedemptions}` : ""}${f.code ? `  code ${f.code}` : ""}`);
        });
      }
      const offer = need(rest[1], "offer id");
      if (act === "on" || act === "off") { const f = await api.airlockUpdateOffer(offer, { active: act === "on" }); return out(f, () => console.log(`✓ ${plain(f.name)} is ${act}.`)); }
      if (act === "give") { const email = need(rest[2], "email"); return out(await api.airlockGiveOffer(offer, email), () => console.log(`✓ ${email} has it.`)); }
      throw new Error(`unknown airlock offers command "${act}" — use on, off or give`);
    }
    case "keys": {
      const act = rest[0];
      if (!act || act === "ls") { const r = await api.airlockKeys(); return out(r, () => { if (!r.length) console.log("No keys. Make one: rolloutlab airlock keys create backend"); for (const k of r) console.log(`${k.id}  ${plain(k.name).padEnd(24)} ${k.hint}  last used ${when(k.lastUsedAt)}`); }); }
      if (act === "create") { const k = await api.airlockCreateKey(need(rest[1], "key name")); return out(k, () => console.log(`Key "${plain(k.name)}":\n\n  ${k.key}\n\nStore it now as a secret in your backend; it won't be shown again.`)); }
      if (act === "revoke") return out(await api.airlockRevokeKey(need(rest[1], "key id")), () => console.log("✓ Revoked. It stopped working."));
      throw new Error(`unknown airlock keys command "${act}" — use create or revoke`);
    }
    case "activity": {
      const r = await api.airlockEvents();
      return out(r, () => { for (const e of r.slice(0, optNum(o.limit, "--limit") ?? 50)) console.log(`${when(e.at)}  ${e.type.padEnd(22)} ${plain(e.email ?? e.userId ?? "")}`); });
    }
    default:
      throw new Error(`unknown airlock command "${sub}" — try rolloutlab --help`);
  }
}
