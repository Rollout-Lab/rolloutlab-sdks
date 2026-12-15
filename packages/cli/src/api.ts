import type { Config } from "./config.js";

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) {
    const b = body as { message?: string; issues?: string[]; error?: string } | null;
    super(b?.message ?? b?.issues?.join("; ") ?? b?.error ?? `HTTP ${status}`);
  }
}

/** What an integration token (rl_int_…) may do. Send `flags` or `tag`, or neither for every flag in the project. */
export interface IntegrationScope {
  project: string;
  environments: string[];
  flags?: string[];
  tag?: string;
  actions: string[];
  protectedMode?: "change_request" | "apply";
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

  /** Same as req, for endpoints that answer with plain text. */
  async reqText(path: string): Promise<string> {
    if (!this.cfg.token) throw new Error("Not logged in. Run `rolloutlab login --token <token>` or set ROLLOUTLAB_TOKEN.");
    const res = await this.fetchImpl(`${this.cfg.url.replace(/\/$/, "")}/api/v1${path}`, { headers: { authorization: `Bearer ${this.cfg.token}` } });
    const text = await res.text();
    if (!res.ok) {
      let body: unknown = text;
      try { body = JSON.parse(text); } catch { /* plain text error */ }
      throw new ApiError(res.status, body);
    }
    return text;
  }

  me = () => this.req("GET", "/me");
  welcome = (foundUs?: string, detail?: string) => this.req("POST", "/me/welcome", { foundUs, detail });
  foundUs = () => this.req("GET", "/admin/found-us");
  usage = () => this.req("GET", "/usage");
  tokens = () => this.req<any[]>("GET", "/tokens");
  createToken = (name: string, kind: "human" | "agent" | "integration", expiresInDays?: number, scope?: IntegrationScope) =>
    this.req("POST", "/tokens", { name, kind, expiresInDays, ...scope });
  revokeToken = (id: string) => this.req("DELETE", `/tokens/${encodeURIComponent(id)}`);
  /** Embed session for the flag admin widget (ROL-79). Call with an integration token. */
  createEmbedSession = (s: { actor: string; environments?: string[]; flags?: string[]; actions?: ("read" | "toggle" | "rollout")[]; ttlSeconds?: number; origins?: string[] }) =>
    this.req<{ session: string; expiresAt: number; project: string; environments: string[] }>("POST", "/embed/sessions", s);
  // Webhooks (ROL-97): owners and admins, Pro and up.
  webhooks = () => this.req<{ webhooks: any[]; events: string[] }>("GET", "/webhooks");
  createWebhook = (w: { url: string; events: string[]; description?: string; project?: string | null; environments?: string[] | null }) => this.req<any>("POST", "/webhooks", w);
  updateWebhook = (id: string, patch: { url?: string; events?: string[]; description?: string; project?: string | null; environments?: string[] | null; active?: boolean }) =>
    this.req<any>("PATCH", `/webhooks/${encodeURIComponent(id)}`, patch);
  deleteWebhook = (id: string) => this.req("DELETE", `/webhooks/${encodeURIComponent(id)}`);
  rotateWebhookSecret = (id: string) => this.req<any>("POST", `/webhooks/${encodeURIComponent(id)}/rotate-secret`);
  testWebhook = (id: string) => this.req<any>("POST", `/webhooks/${encodeURIComponent(id)}/test`);
  webhookDeliveries = (id: string) => this.req<any[]>("GET", `/webhooks/${encodeURIComponent(id)}/deliveries`);
  redeliverWebhook = (id: string, delivery: string) => this.req<any>("POST", `/webhooks/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(delivery)}/redeliver`);
  rotateKeys = (env: string, key: "server" | "client" | "both", graceHours: number) =>
    this.req("POST", `/projects/${this.project}/environments/${encodeURIComponent(env)}/keys/rotate`, { key, graceHours });
  members = () => this.req("GET", "/members");
  invite = (email: string, role: "owner" | "admin" | "developer" | "viewer" = "developer") => this.req("POST", "/members/invites", { email, role });
  resendInvite = (id: string) => this.req("POST", `/members/invites/${encodeURIComponent(id)}/resend`);
  revokeInvite = (id: string) => this.req("DELETE", `/members/invites/${encodeURIComponent(id)}`);
  updateMember = (userId: string, patch: { role?: "owner" | "admin" | "developer" | "viewer"; suspended?: boolean }) =>
    this.req("PATCH", `/members/${encodeURIComponent(userId)}`, patch);
  billing = () => this.req("GET", "/billing");
  setSamlConnections = (connections: number) => this.req("PUT", "/billing/addons/saml_sso", { connections });
  cancelQuote = () => this.req("GET", "/billing/cancel");
  cancelPlan = (when: "period_end" | "now" = "period_end") => this.req("POST", "/billing/cancel", { when });
  undoCancel = () => this.req("POST", "/billing/cancel/undo");
  /** Redeems a promo or trial code for the org (owners). */
  redeemPromo = (code: string) => this.req("POST", "/billing/promo", { code });
  setEarlyAdopter = (enabled: boolean) => this.req("PUT", "/billing/early-adopter", { enabled });
  account = () => this.req("GET", "/account");
  updateAccount = (patch: { name?: string; avatarUrl?: string | null; preferences?: { theme?: "system" | "light" | "dark"; defaultProject?: string | null; notifications?: { approvals?: boolean; usage?: boolean } } }) =>
    this.req("PATCH", "/account", patch);
  /** Passkeys are added in the dashboard (the browser makes them); this removes one. */
  /** Permanent. Signed-in people only (API tokens have no account). */
  deleteAccount = (confirmEmail: string) => this.req("POST", "/account/delete", { confirm: confirmEmail });
  removePasskey = (id: string) => this.req("DELETE", `/account/passkeys/${encodeURIComponent(id)}`);
  org = () => this.req("GET", "/org");
  updateOrg = (patch: { name?: string; key?: string; logoUrl?: string | null; timezone?: string; legalName?: string | null; billingEmail?: string | null; website?: string | null }) =>
    this.req("PATCH", "/org", patch);
  companySetup = () => this.req("GET", "/org/company-setup");
  transferOwnership = (userId: string) => this.req("POST", "/org/transfer", { userId });
  deleteOrg = (confirm: string) => this.req("POST", "/org/delete", { confirm });
  cancelOrgDeletion = () => this.req("POST", "/org/delete/cancel");
  // AI & agents settings (ROL-94): what agents may do, where, and when a person approves. Owners and admins change it.
  agentPolicy = () => this.req("GET", "/org/agent-policy");
  setAgentPolicy = (patch: Record<string, unknown>) => this.req("PUT", "/org/agent-policy", patch);
  resetAgentPolicy = () => this.req("DELETE", "/org/agent-policy");
  orgAudit = (limit = 50) => this.req("GET", `/org/audit?limit=${limit}`);
  // Data export (ROL-228): owners and admins, signed in or with a personal token.
  exportOrg = () => this.req("GET", "/org/export?download=0");
  /** One page of raw SDK events, oldest first. Pass the previous page's `next` as `after`; `next` is null on the last page. */
  exportEvents = (after?: string | number, limit = 5000) =>
    this.req<{ events: any[]; next: string | null }>("GET", `/org/export/events?limit=${limit}${after ? `&after=${encodeURIComponent(String(after))}` : ""}`);
  migrationPrompt = () => this.reqText("/org/export/prompt");
  /** Workspace import (ROL-102): preview first, then import the same file with the same options. */
  previewImport = (file: unknown, options: Record<string, unknown> = {}) => this.req<any>("POST", "/org/import/preview", { file, options });
  importWorkspace = (file: unknown, options: Record<string, unknown> = {}) => this.req<any>("POST", "/org/import", { file, options });
  // Privacy requests (ROL-229): everything held for one end user, by context key.
  private privacyPath = (key: string, suffix = "", project?: string) =>
    `/privacy/contexts/${encodeURIComponent(key)}${suffix}${project ? `?project=${encodeURIComponent(project)}` : ""}`;
  privacyLookup = (key: string, project?: string) => this.req("GET", this.privacyPath(key, "", project));
  privacyExport = (key: string, project?: string) => this.req("GET", this.privacyPath(key, "/export", project) + (project ? "&" : "?") + "download=0");
  privacyErase = (key: string, opts: { removeFromTargeting?: boolean; project?: string } = {}) =>
    this.req("POST", this.privacyPath(key, "/erase", opts.project), { confirm: key, removeFromTargeting: opts.removeFromTargeting ?? true });
  workspaceAccess = () => this.req("GET", "/org/access");
  setWorkspaceAccess = (patch: { inviteLink?: boolean; joinRole?: "admin" | "developer" | "viewer" }) => this.req("PUT", "/org/access", patch);
  regenerateInviteLink = () => this.req("POST", "/org/access/invite-link/regenerate");
  addDomain = (domain: string) => this.req("POST", "/org/access/domains", { domain });
  verifyDomain = (domain: string) => this.req("POST", `/org/access/domains/${encodeURIComponent(domain)}/verify`);
  removeDomain = (domain: string) => this.req("DELETE", `/org/access/domains/${encodeURIComponent(domain)}`);
  removeMember = (userId: string) => this.req("DELETE", `/members/${encodeURIComponent(userId)}`);
  projects = () => this.req("GET", "/projects");
  createProject = (key: string, name?: string) => this.req("POST", "/projects", { key, name });
  getProject = (key = this.cfg.project!) => this.req("GET", `/projects/${encodeURIComponent(key)}`);
  renameProject = (name: string, key = this.cfg.project!) => this.req("PATCH", `/projects/${encodeURIComponent(key)}`, { name });
  /** Deletes the project and everything in it. Owners and admins only; `confirm` must repeat the key. */
  deleteProject = (key: string, confirm: string) => this.req("DELETE", `/projects/${encodeURIComponent(key)}`, { confirm });
  createEnvironment = (env: { key: string; name?: string; protected?: boolean; color?: string }) => this.req("POST", `/projects/${this.project}/environments`, env);
  /** Rename an environment or change its color. Its key and SDK keys stay the same. */
  updateEnvironment = (env: string, patch: { name?: string; color?: string | null }) =>
    this.req("PATCH", `/projects/${this.project}/environments/${encodeURIComponent(env)}`, patch);
  labels = () => this.req<{ name: string; color: string; description: string; flags: number }[]>("GET", `/projects/${this.project}/labels`);
  createLabel = (label: { name: string; color?: string; description?: string }) => this.req("POST", `/projects/${this.project}/labels`, label);
  updateLabel = (name: string, patch: { name?: string; color?: string; description?: string }) =>
    this.req("PATCH", `/projects/${this.project}/labels/${encodeURIComponent(name)}`, patch);
  deleteLabel = (name: string) => this.req("DELETE", `/projects/${this.project}/labels/${encodeURIComponent(name)}`);

  flags = (q?: { q?: string; tag?: string }) => {
    const qs = new URLSearchParams(Object.entries(q ?? {}).filter(([, v]) => v) as [string, string][]).toString();
    return this.req<any[]>("GET", `/projects/${this.project}/flags${qs ? `?${qs}` : ""}`);
  };
  flag = (key: string) => this.req("GET", `/projects/${this.project}/flags/${encodeURIComponent(key)}`);
  createFlag = (input: Record<string, unknown>) => this.req("POST", `/projects/${this.project}/flags`, input);
  updateFlag = (key: string, patch: Record<string, unknown>) => this.req("PATCH", `/projects/${this.project}/flags/${encodeURIComponent(key)}`, patch);
  /** Lean flag list for one environment (stable embed endpoint). */
  envFlags = (env = this.environment) => this.req("GET", `/projects/${this.project}/environments/${encodeURIComponent(env)}/flags`);
  envFlag = (key: string, env = this.environment) => this.req("GET", `/projects/${this.project}/environments/${encodeURIComponent(env)}/flags/${encodeURIComponent(key)}`);
  archiveFlag = (key: string) => this.req("DELETE", `/projects/${this.project}/flags/${encodeURIComponent(key)}`);
  restoreFlag = (key: string) => this.req("POST", `/projects/${this.project}/flags/${encodeURIComponent(key)}/restore`);

  private envPath = (flag: string, env?: string) =>
    `/projects/${this.project}/flags/${encodeURIComponent(flag)}/environments/${encodeURIComponent(env ?? this.environment)}`;
  toggle = (flag: string, enabled: boolean, env?: string, reason?: string) => this.req("POST", `${this.envPath(flag, env)}/toggle`, { enabled, reason });
  rollout = (flag: string, body: Record<string, unknown>, env?: string) => this.req("POST", `${this.envPath(flag, env)}/rollout`, body);
  setConfig = (flag: string, config: Record<string, unknown>, env?: string) => this.req("PUT", this.envPath(flag, env), config);
  upsertRule = (flag: string, rule: Record<string, unknown>, env?: string, reason?: string) => this.req("POST", `${this.envPath(flag, env)}/rules`, { rule, reason });
  deleteRule = (flag: string, ruleId: string, env?: string) => this.req("DELETE", `${this.envPath(flag, env)}/rules/${encodeURIComponent(ruleId)}`);
  // Guides (ROL-113)
  private guidePath = (key: string) => `/projects/${this.project}/guides/${encodeURIComponent(key)}`;
  guides = (archived = false) => this.req<any[]>("GET", `/projects/${this.project}/guides${archived ? "?archived=true" : ""}`);
  guide = (key: string) => this.req("GET", this.guidePath(key));
  createGuide = (input: Record<string, unknown>) => this.req("POST", `/projects/${this.project}/guides`, input);
  updateGuide = (key: string, patch: Record<string, unknown>) => this.req("PATCH", this.guidePath(key), patch);
  archiveGuide = (key: string) => this.req("DELETE", this.guidePath(key));
  restoreGuide = (key: string) => this.req("POST", `${this.guidePath(key)}/restore`, {});
  duplicateGuide = (key: string, newKey: string, name?: string) => this.req("POST", `${this.guidePath(key)}/duplicate`, { key: newKey, name });
  addGuideStep = (key: string, step: Record<string, unknown>) => this.req("POST", `${this.guidePath(key)}/steps`, step);
  updateGuideStep = (key: string, stepId: string, patch: Record<string, unknown>) => this.req("PATCH", `${this.guidePath(key)}/steps/${encodeURIComponent(stepId)}`, patch);
  deleteGuideStep = (key: string, stepId: string) => this.req("DELETE", `${this.guidePath(key)}/steps/${encodeURIComponent(stepId)}`);
  reorderGuideSteps = (key: string, steps: string[]) => this.req("PUT", `${this.guidePath(key)}/steps/order`, { steps });
  guideVersion = (key: string, version: number) => this.req("GET", `${this.guidePath(key)}/versions/${version}`);
  publishGuide = (key: string, environments: string[], reason?: string) => this.req("POST", `${this.guidePath(key)}/publish`, { environments, reason });
  pauseGuide = (key: string, env?: string, reason?: string) => this.req("POST", `${this.guidePath(key)}/environments/${encodeURIComponent(env ?? this.environment)}/pause`, { reason });
  resumeGuide = (key: string, env?: string, reason?: string) => this.req("POST", `${this.guidePath(key)}/environments/${encodeURIComponent(env ?? this.environment)}/resume`, { reason });
  guideSettings = (env?: string) => this.req("GET", `/projects/${this.project}/environments/${encodeURIComponent(env ?? this.environment)}/guide-settings`);
  setGuideSettings = (settings: { maxAutoPerSession: number | null; minMinutesBetween: number | null }, env?: string) =>
    this.req("PUT", `/projects/${this.project}/environments/${encodeURIComponent(env ?? this.environment)}/guide-settings`, settings);
  explainGuides = (context: Record<string, unknown>, activation?: Record<string, unknown>, env?: string) =>
    this.req("POST", `/projects/${this.project}/environments/${encodeURIComponent(env ?? this.environment)}/guides/explain`, { context, activation });
  resetGuideState = (contextKey: string, guide?: string, env?: string) =>
    this.req("DELETE", `/projects/${this.project}/environments/${encodeURIComponent(env ?? this.environment)}/guides/state/${encodeURIComponent(contextKey)}${guide ? `?guide=${encodeURIComponent(guide)}` : ""}`);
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
