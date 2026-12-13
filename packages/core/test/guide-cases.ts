/**
 * Cross-language guide eligibility cases (ROL-114), generated from core's selectGuide().
 * Every SDK that renders guides runs these and must pick the same guide for the same reasons.
 * Regenerate with: UPDATE_SDK_CASES=1 npx vitest run packages/core/test/guide-cases.test.ts
 */
import { selectGuide, type GuideEvalInput, type GuideSnapshot } from "../src/index.js";

export const GUIDE_CASES_VERSION = 1;
const NOW = Date.parse("2027-03-01T12:00:00Z");

const g = (key: string, extra: Partial<GuideSnapshot> = {}): GuideSnapshot => ({
  key, version: 1, type: "modal", name: key, priority: 0,
  steps: [{ id: "s1", body: "Hi", buttons: [] }],
  trigger: { type: "page" }, frequency: { type: "once" }, ...extra,
});

type Input = Omit<GuideEvalInput, "flag"> & { flags?: Record<string, { variation: string | null; value: unknown }> };
const C = (name: string, input: Partial<Input>) => ({ name, input: { guides: [], context: { key: "user-1" }, activation: { type: "page", url: "/" }, now: NOW, ...input } as Input });

const RAW = [
  C("no guides", {}),
  C("page trigger, any url", { guides: [g("a")] }),
  C("url glob on path", { guides: [g("a", { trigger: { type: "page", url: "/settings/*" } })], activation: { type: "page", url: "https://app.example.com/settings/billing?tab=1" } }),
  C("url glob misses", { guides: [g("a", { trigger: { type: "page", url: "/settings/*" } })], activation: { type: "page", url: "/dashboard" } }),
  C("trailing slash ignored", { guides: [g("a", { trigger: { type: "page", url: "/projects/" } })], activation: { type: "page", url: "/projects" } }),
  C("query only when pattern has one", { guides: [g("a", { trigger: { type: "page", url: "/x?tab=*" } }), g("b", { trigger: { type: "page", url: "/x" } })], activation: { type: "page", url: "/x?tab=2" } }),
  C("full url pattern", { guides: [g("a", { trigger: { type: "page", url: "https://app.example.com/*" } })], activation: { type: "page", url: "https://APP.example.com/home" } }),
  C("click trigger", { guides: [g("a", { trigger: { type: "click", selector: "#save" } })], activation: { type: "click", selector: "#save", url: "/" } }),
  C("element trigger with url", { guides: [g("a", { trigger: { type: "element", selector: "[data-rl-guide=nav]", url: "/home" } })], activation: { type: "element", selector: "[data-rl-guide=nav]", url: "/other" } }),
  C("event trigger", { guides: [g("a", { trigger: { type: "event", event: "export" } }), g("b", { trigger: { type: "event", event: "import" } })], activation: { type: "event", event: "export" } }),
  C("manual trigger never auto-starts", { guides: [g("a", { trigger: { type: "manual" } })] }),
  C("manual activation picks only that guide, ignoring trigger and frequency", { guides: [g("a", { trigger: { type: "manual" } }), g("b", { priority: 9 })], activation: { type: "manual", guide: "a" }, states: { a: { shownCount: 3, completedAt: NOW - 1 } } }),
  C("priority wins, ties by key", { guides: [g("c", { priority: 1 }), g("b", { priority: 5 }), g("a", { priority: 5 })] }),
  C("schedule not started", { guides: [g("a", { schedule: { start: "2027-03-01T09:00", timezone: "America/New_York" } })] }),
  C("schedule started in zone", { guides: [g("a", { schedule: { start: "2027-03-01T06:00", timezone: "America/New_York" } })] }),
  C("schedule ended", { guides: [g("a", { schedule: { end: "2027-03-01T11:00Z" } })] }),
  C("audience rules: any rule matches", { guides: [g("a", { audience: { rules: [{ clauses: [{ attribute: "plan", op: "in", values: ["team"] }] }, { clauses: [{ attribute: "role", op: "in", values: ["admin"] }] }] } })], context: { key: "u", plan: "pro", role: "admin" } }),
  C("audience rules: no rule matches", { guides: [g("a", { audience: { rules: [{ clauses: [{ attribute: "plan", op: "in", values: ["team"] }] }] } })], context: { key: "u", plan: "pro" } }),
  C("audience semver", { guides: [g("a", { audience: { rules: [{ clauses: [{ attribute: "appVersion", op: "semverLt", values: ["2.0.0"] }] }] } })], context: { key: "u", appVersion: "1.9.3" } }),
  ...["user-1", "user-2", "user-3", "user-4", "user-5", "user-6", "user-7", "user-8"].map((k) =>
    C(`percentage 50 for ${k}`, { guides: [g("half", { audience: { percentage: 50 } })], context: { key: k } })),
  C("flag gate truthy", { guides: [g("a", { audience: { flag: { key: "new-ui" } } })], flags: { "new-ui": { variation: "on", value: true } } }),
  C("flag gate falsy", { guides: [g("a", { audience: { flag: { key: "new-ui" } } })], flags: { "new-ui": { variation: "off", value: false } } }),
  C("flag gate variation", { guides: [g("a", { audience: { flag: { key: "exp", variation: "b" } } })], flags: { exp: { variation: "a", value: "a" } } }),
  C("flag gate missing flag", { guides: [g("a", { audience: { flag: { key: "nope" } } })] }),
  C("once: already shown", { guides: [g("a")], states: { a: { shownCount: 1, lastShownAt: NOW - 1000 } } }),
  C("until_dismissed: dismissed", { guides: [g("a", { frequency: { type: "until_dismissed" } })], states: { a: { shownCount: 1, dismissedAt: NOW - 1000 } } }),
  C("until_dismissed: shown, not dismissed", { guides: [g("a", { frequency: { type: "until_dismissed" } })], states: { a: { shownCount: 2 } } }),
  C("until_completed: dismissed still shows", { guides: [g("a", { frequency: { type: "until_completed" } })], states: { a: { dismissedAt: NOW - 1 } } }),
  C("until_completed: completed", { guides: [g("a", { frequency: { type: "until_completed" } })], states: { a: { completedAt: NOW - 1 } } }),
  C("every_session: same session", { guides: [g("a", { frequency: { type: "every_session" } })], session: { id: "s1" }, states: { a: { lastSessionId: "s1", shownCount: 1 } } }),
  C("every_session: new session", { guides: [g("a", { frequency: { type: "every_session" } })], session: { id: "s2" }, states: { a: { lastSessionId: "s1", shownCount: 1 } } }),
  C("every_n_days: too soon", { guides: [g("a", { frequency: { type: "every_n_days", days: 7 } })], states: { a: { lastShownAt: NOW - 6 * 86_400_000 } } }),
  C("every_n_days: due", { guides: [g("a", { frequency: { type: "every_n_days", days: 7 } })], states: { a: { lastShownAt: NOW - 7 * 86_400_000 } } }),
  C("one guide on screen at a time", { guides: [g("a")], showing: "other" }),
  C("manual replaces the guide on screen", { guides: [g("a")], showing: "other", activation: { type: "manual", guide: "a" } }),
  C("throttle per session", { guides: [g("a"), g("urgent", { bypassThrottle: true, priority: -1 })], session: { id: "s", autoShown: 1 }, throttle: { maxAutoPerSession: 1 } }),
  C("throttle minutes between", { guides: [g("a")], session: { id: "s", lastAutoShownAt: NOW - 30 * 60_000 }, throttle: { minMinutesBetween: 60 } }),
  C("throttle minutes passed", { guides: [g("a")], session: { id: "s", lastAutoShownAt: NOW - 61 * 60_000 }, throttle: { minMinutesBetween: 60 } }),
  C("manual ignores throttle", { guides: [g("a")], session: { id: "s", autoShown: 5 }, throttle: { maxAutoPerSession: 1 }, activation: { type: "manual", guide: "a" } }),
];

export function buildGuideCases() {
  return {
    version: GUIDE_CASES_VERSION,
    note: "Generated from @rolloutlab/core selectGuide(). `flags` stands in for the flag lookup: a missing key means the flag doesn't exist.",
    cases: RAW.map(({ name, input }) => {
      const { flags, ...rest } = input;
      return { name, input, expected: selectGuide({ ...rest, flag: (k) => flags?.[k] }) };
    }),
  };
}
