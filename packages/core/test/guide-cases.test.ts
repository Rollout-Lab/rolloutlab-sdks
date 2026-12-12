import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyGuideEvent, selectGuide, urlMatches } from "../src/index.js";
import { buildGuideCases } from "./guide-cases.js";

/** Shared fixture every guide renderer (web, iOS, Android, Flutter) must pass. */
const FILE = fileURLToPath(new URL("./fixtures/guide_cases.json", import.meta.url));

describe("guide eligibility", () => {
  it("checked-in JSON matches what core produces", () => {
    const json = JSON.stringify(buildGuideCases(), null, 2) + "\n";
    if (process.env.UPDATE_SDK_CASES) writeFileSync(FILE, json);
    expect(existsSync(FILE), `${FILE} is missing; run UPDATE_SDK_CASES=1 npx vitest run packages/core/test/guide-cases.test.ts`).toBe(true);
    expect(readFileSync(FILE, "utf8"), "guide cases drifted from core; regenerate with UPDATE_SDK_CASES=1").toBe(json);
  });

  it("gives the answers the rules promise", () => {
    const byName = Object.fromEntries(buildGuideCases().cases.map((c) => [c.name, c.expected]));
    expect(byName["no guides"]!.guide).toBeNull();
    expect(byName["url glob on path"]!.guide).toBe("a");
    expect(byName["url glob misses"]!.candidates[0]!.reason).toBe("TRIGGER");
    expect(byName["query only when pattern has one"]!.candidates.map((c) => c.eligible)).toEqual([true, true]);
    expect(byName["manual trigger never auto-starts"]!.guide).toBeNull();
    expect(byName["manual activation picks only that guide, ignoring trigger and frequency"]).toMatchObject({ guide: "a", auto: false });
    expect(byName["priority wins, ties by key"]).toMatchObject({ guide: "a", candidates: [{ key: "a", eligible: true }, { key: "b", reason: "LOWER_PRIORITY" }, { key: "c", reason: "LOWER_PRIORITY" }] });
    expect(byName["schedule not started"]!.candidates[0]!.reason).toBe("SCHEDULE");
    expect(byName["schedule started in zone"]!.guide).toBe("a");
    expect(byName["schedule ended"]!.candidates[0]!.reason).toBe("SCHEDULE");
    expect(byName["audience rules: any rule matches"]!.guide).toBe("a");
    expect(byName["audience rules: no rule matches"]!.candidates[0]!.reason).toBe("AUDIENCE");
    expect(byName["flag gate truthy"]!.guide).toBe("a");
    for (const n of ["flag gate falsy", "flag gate variation", "flag gate missing flag"]) expect(byName[n]!.candidates[0]!.reason).toBe("FLAG");
    expect(byName["once: already shown"]!.candidates[0]!.reason).toBe("FREQUENCY");
    expect(byName["until_dismissed: shown, not dismissed"]!.guide).toBe("a");
    expect(byName["until_completed: dismissed still shows"]!.guide).toBe("a");
    expect(byName["every_session: same session"]!.guide).toBeNull();
    expect(byName["every_session: new session"]!.guide).toBe("a");
    expect(byName["every_n_days: too soon"]!.guide).toBeNull();
    expect(byName["every_n_days: due"]!.guide).toBe("a");
    expect(byName["one guide on screen at a time"]!.candidates[0]!.reason).toBe("SHOWING");
    expect(byName["manual replaces the guide on screen"]!.guide).toBe("a");
    expect(byName["throttle per session"]).toMatchObject({ guide: "urgent", auto: false });
    expect(byName["throttle minutes between"]!.candidates[0]!.reason).toBe("THROTTLED");
    expect(byName["throttle minutes passed"]).toMatchObject({ guide: "a", auto: true });
    expect(byName["manual ignores throttle"]!.guide).toBe("a");
    const half = Object.entries(byName).filter(([n]) => n.startsWith("percentage 50")).map(([, d]) => d.guide);
    expect(half.filter(Boolean).length).toBeGreaterThan(0);
    expect(half.filter((x) => !x).length).toBeGreaterThan(0);
  });

  it("percentage rollouts are stable and roughly fair", () => {
    const guide = { key: "half", version: 1, type: "modal" as const, name: "h", priority: 0, steps: [], trigger: { type: "page" as const }, frequency: { type: "once" as const }, audience: { percentage: 30 } };
    let shown = 0;
    for (let i = 0; i < 4000; i++) if (selectGuide({ guides: [guide], context: { key: `u${i}` }, activation: { type: "page", url: "/" } }).guide) shown++;
    expect(shown / 4000).toBeGreaterThan(0.27);
    expect(shown / 4000).toBeLessThan(0.33);
  });

  it("matches urls", () => {
    expect(urlMatches(undefined, "/anything")).toBe(true);
    expect(urlMatches("/", "https://x.dev/")).toBe(true);
    expect(urlMatches("/", "https://x.dev")).toBe(true);
    expect(urlMatches("/a/*/c", "/a/b/c")).toBe(true);
    expect(urlMatches("/a.b", "/axb")).toBe(false);
    expect(urlMatches("/flags", "/flags#top")).toBe(true);
  });

  it("applies state events", () => {
    let s = applyGuideEvent(undefined, { event: "shown", sessionId: "s1", step: "one", ts: 1 });
    expect(s).toEqual({ shownCount: 1, lastShownAt: 1, lastSessionId: "s1", step: "one" });
    s = applyGuideEvent(s, { event: "step", step: "two", ts: 2 });
    s = applyGuideEvent(s, { event: "dismissed", ts: 3 });
    expect(s).toMatchObject({ step: "two", dismissedAt: 3 });
    s = applyGuideEvent(s, { event: "completed", ts: 4 });
    expect(s.completedAt).toBe(4);
    expect(s.step).toBeUndefined();
  });
});
