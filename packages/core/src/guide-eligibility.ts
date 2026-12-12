/**
 * Guide eligibility (ROL-114): which guide, if any, should a user see right now?
 * Pure and synchronous like evaluate(): SDKs run it on the payload from GET /sdk/v1/guides plus the user's guide state.
 * Non-JS SDKs port this file and must pass packages/core/test/fixtures/guide_cases.json.
 */
import { bucket } from "./hash.js";
import { clauseMatches } from "./evaluate.js";
import { scheduleBounds, type GuideSnapshot, type GuideTrigger } from "./guides.js";
import type { EvalContext } from "./types.js";

/** What one user has done with one guide. Stored server-side per environment and context key, cached locally. */
export interface GuideUserState {
  /** Times the guide started (first step shown). */
  shownCount?: number;
  lastShownAt?: number;
  /** Session the guide last started in. */
  lastSessionId?: string;
  /** Step the user last saw, to resume walkthroughs. */
  step?: string;
  dismissedAt?: number;
  completedAt?: number;
}

/** Workspace limits per environment so users aren't flooded. Unset means no limit. */
export interface GuideThrottle {
  /** Auto-started guides per session. */
  maxAutoPerSession?: number | null;
  /** Minutes between two auto-started guides, across sessions. */
  minMinutesBetween?: number | null;
}

/** What just happened in the app. */
export type GuideActivation =
  | { type: "page"; url: string }
  | { type: "element"; selector: string; url?: string }
  | { type: "click"; selector: string; url?: string }
  | { type: "event"; event: string }
  /** showGuide(key) from code. */
  | { type: "manual"; guide: string };

export interface GuideSession {
  id: string;
  /** Auto-started guides so far this session. */
  autoShown?: number;
  /** Last time any guide auto-started for this user (any session). */
  lastAutoShownAt?: number;
}

export interface GuideEvalInput {
  guides: GuideSnapshot[];
  context: EvalContext;
  activation: GuideActivation;
  states?: Record<string, GuideUserState>;
  session?: GuideSession;
  throttle?: GuideThrottle;
  /** For flag-gated guides: what the flag serves this context. Missing flag → not eligible. */
  flag?: (flagKey: string) => { variation: string | null; value: unknown } | undefined;
  /** A guide already on screen. Only a manual showGuide() replaces it. */
  showing?: string;
  now?: number;
}

export type GuideSkipReason =
  | "NOT_REQUESTED" // manual activation for another guide
  | "TRIGGER"
  | "SCHEDULE"
  | "AUDIENCE"
  | "PERCENTAGE"
  | "FLAG"
  | "FREQUENCY"
  | "SHOWING"
  | "THROTTLED"
  | "LOWER_PRIORITY";

export interface GuideCandidate {
  key: string;
  eligible: boolean;
  /** Why it isn't shown. Absent for the chosen guide. */
  reason?: GuideSkipReason;
}

export interface GuideDecision {
  /** The guide to show, or null. */
  guide: string | null;
  /** True when the chosen guide counts against the throttle (not manual, not bypassThrottle). */
  auto: boolean;
  candidates: GuideCandidate[];
}

const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** Path (and query, if the pattern has one) of a URL or path, without a trailing slash. */
function urlPart(url: string, withQuery: boolean): string {
  let rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").replace(/#.*$/, "");
  if (!withQuery) rest = rest.replace(/\?.*$/, "");
  if (!rest.startsWith("/")) rest = `/${rest}`;
  return rest.length > 1 ? rest.replace(/\/(?=\?|$)/, "") : rest;
}

/**
 * Glob match on a page URL. `*` matches anything, including slashes. Patterns starting with http(s):// match the
 * full URL; others match the path, and the query string only when the pattern has a `?`. Trailing slashes don't matter.
 */
export function urlMatches(pattern: string | undefined, url: string): boolean {
  if (!pattern || pattern === "*") return true;
  const full = /^https?:\/\//i.test(pattern);
  const withQuery = pattern.includes("?");
  const target = full ? url.replace(/#.*$/, "").replace(/\/(?=\?|$)/, "") : urlPart(url, withQuery);
  const pat = full ? pattern.replace(/\/(?=\?|$)/, "") : urlPart(pattern, withQuery);
  const re = new RegExp(`^${pat.split("*").map(escape).join(".*")}$`, full ? "i" : "");
  return re.test(target);
}

export function triggerMatches(trigger: GuideTrigger, a: GuideActivation): boolean {
  switch (trigger.type) {
    case "page":
      return a.type === "page" && urlMatches(trigger.url, a.url);
    case "element":
    case "click":
      return a.type === trigger.type && a.selector === trigger.selector && (!trigger.url || (a.url !== undefined && urlMatches(trigger.url, a.url)));
    case "event":
      return a.type === "event" && a.event === trigger.event;
    case "manual":
      return false;
  }
}

/** Audience rules and percentage. Flag gates are checked separately. */
export function audienceMatches(g: GuideSnapshot, ctx: EvalContext): "AUDIENCE" | "PERCENTAGE" | null {
  const rules = g.audience?.rules ?? [];
  if (rules.length && !rules.some((r) => r.clauses.every((c) => clauseMatches(c, ctx)))) return "AUDIENCE";
  const pct = g.audience?.percentage;
  if (pct !== undefined && pct < 100 && bucket(`guide:${g.key}`, ctx.key) * 100 >= pct) return "PERCENTAGE";
  return null;
}

export function inSchedule(g: GuideSnapshot, now: number): boolean {
  const { start, end } = scheduleBounds(g.schedule);
  return !(start !== undefined && now < start) && !(end !== undefined && now >= end);
}

/** Has the user had enough of this guide? */
export function frequencyAllows(g: GuideSnapshot, s: GuideUserState | undefined, sessionId: string | undefined, now: number): boolean {
  if (!s) return true;
  const f = g.frequency;
  switch (f.type) {
    case "once":
      return !s.shownCount && !s.lastShownAt;
    case "until_completed":
      return !s.completedAt;
    case "until_dismissed":
      return !s.completedAt && !s.dismissedAt;
    case "every_session":
      return !s.completedAt && s.lastSessionId !== sessionId;
    case "every_n_days":
      return !s.completedAt && (!s.lastShownAt || now - s.lastShownAt >= f.days * 86_400_000);
  }
}

/** Every rule in one place: run each guide through them, then pick the highest priority (ties: key order). */
export function selectGuide(input: GuideEvalInput): GuideDecision {
  const now = input.now ?? Date.now();
  const { activation, context, session, throttle } = input;
  const manual = activation.type === "manual" ? activation.guide : undefined;
  const throttled = (() => {
    if (!throttle) return false;
    if (throttle.maxAutoPerSession != null && (session?.autoShown ?? 0) >= throttle.maxAutoPerSession) return true;
    if (throttle.minMinutesBetween != null && session?.lastAutoShownAt !== undefined && now - session.lastAutoShownAt < throttle.minMinutesBetween * 60_000) return true;
    return false;
  })();

  const candidates: GuideCandidate[] = [];
  const eligible: GuideSnapshot[] = [];
  for (const g of [...input.guides].sort((a, b) => b.priority - a.priority || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const skip = (reason: GuideSkipReason) => candidates.push({ key: g.key, eligible: false, reason });
    if (manual !== undefined) {
      if (g.key !== manual) { skip("NOT_REQUESTED"); continue; }
    } else if (!triggerMatches(g.trigger, activation)) { skip("TRIGGER"); continue; }
    if (!inSchedule(g, now)) { skip("SCHEDULE"); continue; }
    const aud = audienceMatches(g, context);
    if (aud) { skip(aud); continue; }
    if (g.audience?.flag) {
      const r = input.flag?.(g.audience.flag.key);
      const want = g.audience.flag.variation;
      if (!r || (want !== undefined ? r.variation !== want : !r.value)) { skip("FLAG"); continue; }
    }
    if (manual === undefined) {
      if (!frequencyAllows(g, input.states?.[g.key], session?.id, now)) { skip("FREQUENCY"); continue; }
      if (input.showing !== undefined) { skip("SHOWING"); continue; }
      if (throttled && !g.bypassThrottle) { skip("THROTTLED"); continue; }
    }
    eligible.push(g);
    candidates.push({ key: g.key, eligible: true });
  }
  const chosen = eligible[0];
  for (const c of candidates) if (c.eligible && c.key !== chosen?.key) c.reason = "LOWER_PRIORITY";
  return { guide: chosen?.key ?? null, auto: !!chosen && manual === undefined && !chosen.bypassThrottle, candidates };
}

export type GuideStateEvent = "shown" | "step" | "dismissed" | "completed";

/** Apply one SDK event to a user's state. The server and SDKs use the same function so offline caches agree. */
export function applyGuideEvent(s: GuideUserState | undefined, e: { event: GuideStateEvent; step?: string; sessionId?: string; ts: number }): GuideUserState {
  const next: GuideUserState = { ...s };
  switch (e.event) {
    case "shown":
      next.shownCount = (next.shownCount ?? 0) + 1;
      next.lastShownAt = e.ts;
      if (e.sessionId) next.lastSessionId = e.sessionId;
      if (e.step) next.step = e.step;
      break;
    case "step":
      if (e.step) next.step = e.step;
      break;
    case "dismissed":
      next.dismissedAt = e.ts;
      if (e.step) next.step = e.step;
      break;
    case "completed":
      next.completedAt = e.ts;
      delete next.step;
      break;
  }
  return next;
}
