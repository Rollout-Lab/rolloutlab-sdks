/**
 * Guides (in-app modals, tooltips, banners, walkthroughs, NPS and polls): the shape every surface shares.
 * The server stores and versions these; SDKs receive published versions only (GuideSnapshot).
 */
import type { Clause } from "./types.js";

export type GuideType = "modal" | "tooltip" | "banner" | "walkthrough" | "nps" | "poll";
export const GUIDE_TYPES: GuideType[] = ["modal", "tooltip", "banner", "walkthrough", "nps", "poll"];

/** Per-environment state. "scheduled" is a live guide whose schedule hasn't started yet. */
export type GuideStatus = "draft" | "scheduled" | "live" | "paused" | "archived";

export type GuideButtonAction =
  | { type: "next" }
  | { type: "back" }
  | { type: "dismiss" }
  /** Marks the guide completed, then closes it. */
  | { type: "complete" }
  | { type: "url"; url: string; newTab?: boolean }
  | { type: "guide"; guide: string };

export interface GuideButton {
  label: string;
  action: GuideButtonAction;
  style?: "primary" | "secondary" | "link";
}

export type GuidePlacement = "auto" | "top" | "bottom" | "left" | "right";

export interface GuideStep {
  /** Stable id, so analytics and user state survive reordering. */
  id: string;
  title?: string;
  /** Markdown. Renderers support a safe subset (no raw HTML). */
  body: string;
  media?: { kind: "image" | "video"; url: string; alt?: string };
  buttons: GuideButton[];
  /** Tooltips and walkthrough steps: what to point at. `selector` is CSS; `element` matches data-rl-guide="…". */
  anchor?: { selector?: string; element?: string };
  placement?: GuidePlacement;
}

/** Colors and shape. Unset fields fall back to the workspace theme, then Rollout Lab's defaults. */
export interface GuideTheme {
  mode?: "light" | "dark" | "auto";
  accent?: string;
  background?: string;
  text?: string;
  font?: string;
  radius?: number;
  logoUrl?: string;
  /** Banners: where on the page. */
  position?: "top" | "bottom";
}

/**
 * Who can see a guide. Flag targeting clauses: a context matches when any rule matches (all clauses in a rule),
 * or always when there are no rules. Then `percentage` keeps a stable share, and `flag` gates it on a flag's variation.
 */
export interface GuideAudience {
  rules?: { id?: string; clauses: Clause[] }[];
  /** 0-100. Buckets on the context key with the guide key as salt. */
  percentage?: number;
  /** Show only when this flag serves `variation` (default: a truthy value). */
  flag?: { key: string; variation?: string };
}

export type GuideTrigger =
  /** On page load or route change when the URL matches. `url` is a glob on the path (`/settings/*`) or a full URL; omitted matches every page. */
  | { type: "page"; url?: string }
  /** When an element appears on a matching page. */
  | { type: "element"; selector: string; url?: string }
  /** When an element is clicked. */
  | { type: "click"; selector: string; url?: string }
  /** When the app calls track(event). */
  | { type: "event"; event: string }
  /** Only from code: showGuide(key). */
  | { type: "manual" };

export type GuideFrequency =
  | { type: "once" }
  | { type: "until_completed" }
  | { type: "until_dismissed" }
  | { type: "every_session" }
  | { type: "every_n_days"; days: number };

export interface GuideSchedule {
  /** ISO 8601 local date-time ("2027-01-05T09:00") read in `timezone`, or with an offset. */
  start?: string;
  end?: string;
  /** IANA zone, e.g. "America/New_York". Default UTC. */
  timezone?: string;
}

/** Everything about a guide that publishing freezes into a version. */
export interface GuideContent {
  type: GuideType;
  name: string;
  steps: GuideStep[];
  theme?: GuideTheme;
  audience?: GuideAudience;
  trigger: GuideTrigger;
  frequency: GuideFrequency;
  schedule?: GuideSchedule;
  /** Higher wins when several guides are eligible at once. */
  priority: number;
  /** Ignore the workspace's throttling limit (urgent notices). Manual triggers always bypass it. */
  bypassThrottle?: boolean;
}

/** A published guide version as SDKs receive it for one environment. */
export interface GuideSnapshot extends GuideContent {
  key: string;
  version: number;
}

const hasOffset = /(?:[zZ]|[+-]\d\d:?\d\d)$/;

/** How far `tz` is ahead of UTC at instant `t`, in ms. */
function tzOffset(t: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(t));
  const g = (k: string) => Number(parts.find((p) => p.type === k)?.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - Math.floor(t / 1000) * 1000;
}

/** A schedule time to epoch ms: with an offset it's absolute, otherwise it's wall-clock time in `tz` (default UTC). NaN if unreadable. */
export function scheduleTime(value: string, tz = "UTC"): number {
  if (hasOffset.test(value)) return Date.parse(value);
  const wall = Date.parse(/^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00:00Z` : `${value}Z`);
  if (Number.isNaN(wall)) return NaN;
  try {
    const first = wall - tzOffset(wall, tz);
    // Across a DST change the offset at the answer can differ from the offset at the guess; one more pass settles it.
    return wall - tzOffset(first, tz);
  } catch {
    return NaN;
  }
}

/** Start and end of a schedule as epoch ms (undefined when open-ended). */
export function scheduleBounds(s: GuideSchedule | undefined): { start?: number; end?: number } {
  if (!s) return {};
  return {
    start: s.start ? scheduleTime(s.start, s.timezone) : undefined,
    end: s.end ? scheduleTime(s.end, s.timezone) : undefined,
  };
}
