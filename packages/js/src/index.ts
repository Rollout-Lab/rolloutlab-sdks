import { evaluate, type EvalContext, type EvalResult, type FlagSnapshot, type FlagValue } from "@rolloutlab/core";

export type { EvalContext, EvalResult, FlagValue } from "@rolloutlab/core";

export interface RolloutlabOptions {
  /** Server key (rl_srv_…) for local evaluation, or client key (rl_cli_…) for browsers/mobile. */
  sdkKey: string;
  baseUrl?: string;
  /** Default context. Server-side apps usually pass a context per call instead. */
  context?: EvalContext;
  /**
   * "local": download the ruleset and evaluate in-process (server keys; zero-latency, works offline).
   * "remote": ask the API to evaluate for the current context (client keys; rules never leave the server).
   * Defaults to "local" for rl_srv_ keys and "remote" otherwise.
   */
  mode?: "local" | "remote";
  /** How often to refresh flags. 0 disables polling. Default 30s. */
  pollIntervalMs?: number;
  /** How often to flush exposure/track events. Default 5s. */
  flushIntervalMs?: number;
  /** Values to serve before the first fetch completes (e.g. from SSR). */
  bootstrap?: Record<string, FlagValue>;
  /** Send exposures for every evaluation, not just rollout/experiment ones. Default false. */
  exposeAll?: boolean;
  fetch?: typeof fetch;
  onError?: (err: unknown) => void;
}

type Listener = (changedKeys: string[]) => void;

interface QueuedEvent {
  type: "exposure" | "track" | "evaluation" | "summary";
  contextKey: string;
  flagKey?: string;
  variation?: string | null;
  metric?: string;
  value?: number;
  ts: number;
}

export class RolloutlabClient {
  private readonly opts: Required<Pick<RolloutlabOptions, "baseUrl" | "pollIntervalMs" | "flushIntervalMs" | "mode">> & RolloutlabOptions;
  private readonly fetchImpl: typeof fetch;
  private context: EvalContext | undefined;
  private ruleset = new Map<string, FlagSnapshot>();
  private remote: Record<string, EvalResult> = {};
  private etag: string | undefined;
  private queue: QueuedEvent[] = [];
  private seen = new Set<string>();
  /** Serve counts since the last flush: "flag\0variation" -> n. Sent as one summary event each. */
  private served = new Map<string, number>();
  private listeners = new Set<Listener>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private readyPromise: Promise<void>;
  private closed = false;

  constructor(options: RolloutlabOptions) {
    const mode = options.mode ?? (options.sdkKey.startsWith("rl_srv_") ? "local" : "remote");
    this.opts = {
      baseUrl: "https://api.rolloutlab.dev",
      pollIntervalMs: 30_000,
      flushIntervalMs: 5_000,
      ...options,
      mode,
    };
    this.opts.baseUrl = this.opts.baseUrl.replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.context = options.context;
    this.readyPromise = this.refresh().catch((e) => this.opts.onError?.(e));
    if (this.opts.pollIntervalMs > 0) this.timers.push(this.interval(() => this.refresh(), this.opts.pollIntervalMs));
    if (this.opts.flushIntervalMs > 0) this.timers.push(this.interval(() => this.flush(), this.opts.flushIntervalMs));
  }

  private interval(fn: () => Promise<unknown>, ms: number) {
    const t = setInterval(() => void fn().catch((e) => this.opts.onError?.(e)), ms);
    // don't keep Node processes alive just for polling
    (t as unknown as { unref?: () => void }).unref?.();
    return t;
  }

  /** Resolves after the first successful (or failed) fetch. */
  ready(): Promise<void> {
    return this.readyPromise;
  }

  private headers() {
    return { "x-rolloutlab-key": this.opts.sdkKey, "content-type": "application/json" };
  }

  /** Re-fetch flags now. Emits "change" with the keys whose values changed. */
  async refresh(): Promise<void> {
    if (this.closed) return;
    if (this.opts.mode === "local") {
      const res = await this.fetchImpl(`${this.opts.baseUrl}/sdk/v1/flags`, {
        headers: { ...this.headers(), ...(this.etag ? { "if-none-match": this.etag } : {}) },
      });
      if (res.status === 304) return;
      if (!res.ok) throw new Error(`rolloutlab: GET /sdk/v1/flags failed (${res.status})`);
      this.etag = res.headers.get("etag") ?? undefined;
      const { flags } = (await res.json()) as { flags: FlagSnapshot[] };
      const changed = flags.filter((f) => this.ruleset.get(f.key)?.config.version !== f.config.version).map((f) => f.key);
      this.ruleset = new Map(flags.map((f) => [f.key, f]));
      if (changed.length) this.emit(changed);
    } else {
      if (!this.context) return;
      const res = await this.fetchImpl(`${this.opts.baseUrl}/sdk/v1/evaluate`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ context: this.context }),
      });
      if (!res.ok) throw new Error(`rolloutlab: POST /sdk/v1/evaluate failed (${res.status})`);
      const { results } = (await res.json()) as { results: Record<string, EvalResult> };
      const changed = Object.keys(results).filter((k) => JSON.stringify(this.remote[k]?.value) !== JSON.stringify(results[k]!.value));
      this.remote = results;
      if (changed.length) this.emit(changed);
    }
  }

  /** For plugins such as @rolloutlab/guides: where and how this client talks to Rollout Lab. */
  get connection(): { sdkKey: string; baseUrl: string; fetch: typeof fetch } {
    return { sdkKey: this.opts.sdkKey, baseUrl: this.opts.baseUrl, fetch: this.fetchImpl };
  }
  /** The default context set with `context` or identify(). */
  getContext(): EvalContext | undefined {
    return this.context;
  }

  /** Switch the default context (e.g. after login). In remote mode this re-fetches. */
  async identify(context: EvalContext): Promise<void> {
    this.context = context;
    if (this.opts.mode === "remote") await this.refresh();
  }

  /** Full evaluation result with reason — useful for debugging and for agents. */
  detail<T extends FlagValue>(key: string, fallback: T, context?: EvalContext): EvalResult<T> {
    const ctx = context ?? this.context;
    let r: EvalResult;
    if (this.opts.mode === "local") {
      if (!ctx) return { flagKey: key, value: fallback, variation: null, reason: { kind: "ERROR", errorKind: "MALFORMED_FLAG" } };
      r = evaluate(this.ruleset.get(key), ctx, fallback);
    } else {
      r = this.remote[key] ?? { flagKey: key, value: fallback, variation: null, reason: { kind: "ERROR", errorKind: "FLAG_NOT_FOUND" } };
    }
    if (r.reason.kind === "ERROR" && this.opts.bootstrap && key in this.opts.bootstrap) {
      r = { ...r, value: this.opts.bootstrap[key]! };
    }
    if (r.reason.kind !== "ERROR" && typeof fallback !== typeof r.value && fallback !== null) {
      r = { ...r, value: fallback, reason: { kind: "ERROR", errorKind: "WRONG_TYPE" } };
    }
    if (ctx && r.variation) this.recordExposure(key, r, ctx.key);
    return { ...r, flagKey: key } as EvalResult<T>;
  }

  variation<T extends FlagValue>(key: string, fallback: T, context?: EvalContext): T {
    return this.detail(key, fallback, context).value;
  }
  bool(key: string, fallback = false, context?: EvalContext): boolean {
    return this.variation(key, fallback, context);
  }
  isEnabled(key: string, context?: EvalContext): boolean {
    return this.bool(key, false, context);
  }
  string(key: string, fallback: string, context?: EvalContext): string {
    return this.variation(key, fallback, context);
  }
  number(key: string, fallback: number, context?: EvalContext): number {
    return this.variation(key, fallback, context);
  }
  json<T extends Record<string, unknown> | unknown[]>(key: string, fallback: T, context?: EvalContext): T {
    return this.variation(key, fallback as FlagValue, context) as T;
  }

  /** Every flag's value for a context (local mode) or the current context (remote mode). */
  all(context?: EvalContext): Record<string, FlagValue> {
    const ctx = context ?? this.context;
    if (this.opts.mode === "remote") return Object.fromEntries(Object.entries(this.remote).map(([k, r]) => [k, r.value]));
    if (!ctx) return {};
    return Object.fromEntries([...this.ruleset.values()].map((f) => [f.key, evaluate(f, ctx).value]));
  }

  /** Record a conversion / metric event for experiments. */
  track(metric: string, value?: number, context?: EvalContext): void {
    const ctx = context ?? this.context;
    if (!ctx) return;
    this.queue.push({ type: "track", metric, value, contextKey: ctx.key, ts: Date.now() });
  }

  on(event: "change", listener: Listener): () => void {
    void event;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(keys: string[]) {
    for (const l of this.listeners) l(keys);
  }

  private recordExposure(flagKey: string, r: EvalResult, contextKey: string) {
    const sk = `${flagKey}\u0000${r.variation}`;
    this.served.set(sk, (this.served.get(sk) ?? 0) + 1);
    const id = `${flagKey}\u0000${r.variation}\u0000${contextKey}`;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    if (this.seen.size > 50_000) this.seen.clear();
    const exposure = this.opts.exposeAll || r.reason.inRollout;
    this.queue.push({ type: exposure ? "exposure" : "evaluation", flagKey, variation: r.variation, contextKey, ts: Date.now() });
  }

  /** Send queued events now. Call before process exit / page hide. */
  async flush(): Promise<void> {
    if (this.served.size) {
      const ctx = this.context?.key ?? "sdk";
      for (const [k, n] of this.served) {
        const [flagKey, variation] = k.split("\u0000");
        this.queue.push({ type: "summary", flagKey, variation, value: n, contextKey: ctx, ts: Date.now() });
      }
      this.served.clear();
    }
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0, 1000);
    try {
      const res = await this.fetchImpl(`${this.opts.baseUrl}/sdk/v1/events`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ events: batch }),
        keepalive: true,
      } as RequestInit);
      if (!res.ok) throw new Error(`rolloutlab: POST /sdk/v1/events failed (${res.status})`);
    } catch (e) {
      // put events back (bounded) and surface the error
      this.queue.unshift(...batch.slice(0, 5000 - this.queue.length));
      throw e;
    }
    if (this.queue.length) await this.flush();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const t of this.timers) clearInterval(t);
    await this.flush().catch((e) => this.opts.onError?.(e));
  }
}

export function createClient(options: RolloutlabOptions): RolloutlabClient {
  return new RolloutlabClient(options);
}
