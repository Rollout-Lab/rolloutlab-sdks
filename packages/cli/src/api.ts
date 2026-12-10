import type { Config } from "./config.js";

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) {
    const b = body as { message?: string; issues?: string[]; error?: string } | null;
    super(b?.message ?? b?.issues?.join("; ") ?? b?.error ?? `HTTP ${status}`);
  }
}

/** Thin typed wrapper over the management API, shared by the CLI and the MCP server. */
export class Api {
  constructor(private cfg: Config, private fetchImpl: typeof fetch = fetch) {}

  get project() {
    if (!this.cfg.project) throw new Error("No project set. Pass --project, set ROLLOUTLAB_PROJECT, or run `rolloutlab init`.");
    return encodeURIComponent(this.cfg.project);
  }
  get environment() {
    return this.cfg.environment ?? "development";
  }

  async req<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.cfg.token) throw new Error("Not logged in. Run `rolloutlab login --token <token>` or set ROLLOUTLAB_TOKEN.");
    const res = await this.fetchImpl(`${this.cfg.url.replace(/\/$/, "")}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.cfg.token}`,
        "content-type": "application/json",
        ...(this.cfg.agent ? { "x-rolloutlab-agent": this.cfg.agent } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ApiError(res.status, json);
    return json as T;
  }

  me = () => this.req("GET", "/me");
  usage = () => this.req("GET", "/usage");
  tokens = () => this.req<any[]>("GET", "/tokens");
  createToken = (name: string, kind: "human" | "agent", expiresInDays?: number) => this.req("POST", "/tokens", { name, kind, expiresInDays });
  revokeToken = (id: string) => this.req("DELETE", `/tokens/${encodeURIComponent(id)}`);
  rotateKeys = (env: string, key: "server" | "client" | "both", graceHours: number) =>
    this.req("POST", `/projects/${this.project}/environments/${encodeURIComponent(env)}/keys/rotate`, { key, graceHours });
  linkWorkosOrg = (organizationId: string | null) => this.req("PUT", "/org/workos", { organizationId });
  projects = () => this.req("GET", "/projects");
  createProject = (key: string, name?: string) => this.req("POST", "/projects", { key, name });
  getProject = (key = this.cfg.project!) => this.req("GET", `/projects/${encodeURIComponent(key)}`);

  flags = (q?: { q?: string; tag?: string }) => {
    const qs = new URLSearchParams(Object.entries(q ?? {}).filter(([, v]) => v) as [string, string][]).toString();
    return this.req<any[]>("GET", `/projects/${this.project}/flags${qs ? `?${qs}` : ""}`);
  };
  flag = (key: string) => this.req("GET", `/projects/${this.project}/flags/${encodeURIComponent(key)}`);
  createFlag = (input: Record<string, unknown>) => this.req("POST", `/projects/${this.project}/flags`, input);
  updateFlag = (key: string, patch: Record<string, unknown>) => this.req("PATCH", `/projects/${this.project}/flags/${encodeURIComponent(key)}`, patch);
  archiveFlag = (key: string) => this.req("DELETE", `/projects/${this.project}/flags/${encodeURIComponent(key)}`);

  private envPath = (flag: string, env?: string) =>
    `/projects/${this.project}/flags/${encodeURIComponent(flag)}/environments/${encodeURIComponent(env ?? this.environment)}`;
  toggle = (flag: string, enabled: boolean, env?: string, reason?: string) => this.req("POST", `${this.envPath(flag, env)}/toggle`, { enabled, reason });
  rollout = (flag: string, body: Record<string, unknown>, env?: string) => this.req("POST", `${this.envPath(flag, env)}/rollout`, body);
  setConfig = (flag: string, config: Record<string, unknown>, env?: string) => this.req("PUT", this.envPath(flag, env), config);
  upsertRule = (flag: string, rule: Record<string, unknown>, env?: string, reason?: string) => this.req("POST", `${this.envPath(flag, env)}/rules`, { rule, reason });
  deleteRule = (flag: string, ruleId: string, env?: string) => this.req("DELETE", `${this.envPath(flag, env)}/rules/${encodeURIComponent(ruleId)}`);
  explain = (context: Record<string, unknown>, env?: string, flags?: string[]) =>
    this.req("POST", `/projects/${this.project}/environments/${encodeURIComponent(env ?? this.environment)}/explain`, { context, flags });

  history = (flag: string, limit = 50) => this.req<any[]>("GET", `/projects/${this.project}/flags/${encodeURIComponent(flag)}/history?limit=${limit}`);
  stats = (flag: string, days = 30) => this.req("GET", `/projects/${this.project}/flags/${encodeURIComponent(flag)}/stats?days=${days}`);
  insights = () => this.req("GET", `/projects/${this.project}/insights`);
  projectSettings = (patch: Record<string, unknown>) => this.req("PATCH", `/projects/${this.project}/settings`, patch);
  staleFlags = (days?: number) => this.req<any[]>("GET", `/projects/${this.project}/stale-flags${days !== undefined ? `?days=${days}` : ""}`);
  audit = (limit = 20) => this.req<any[]>("GET", `/projects/${this.project}/audit?limit=${limit}`);
  changeRequests = () => this.req<any[]>("GET", `/projects/${this.project}/change-requests`);
  review = (id: string, decision: "approve" | "reject") => this.req("POST", `/change-requests/${encodeURIComponent(id)}/${decision}`);

  experiments = () => this.req<any[]>("GET", `/projects/${this.project}/experiments`);
  createExperiment = (input: Record<string, unknown>) => this.req("POST", `/projects/${this.project}/experiments`, input);
  experimentAction = (key: string, action: "start" | "stop") => this.req("POST", `/projects/${this.project}/experiments/${encodeURIComponent(key)}/${action}`);
  results = (key: string) => this.req("GET", `/projects/${this.project}/experiments/${encodeURIComponent(key)}/results`);
}
