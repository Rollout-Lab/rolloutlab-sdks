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
  /** limits: personal and agent tokens only (ROL-25): the projects and environment keys the token may use. */
  createToken = (name: string, kind: "human" | "agent" | "integration", expiresInDays?: number, scope?: IntegrationScope, limits?: { projects?: string[]; environments?: string[] }) =>
    this.req("POST", "/tokens", { name, kind, expiresInDays, ...scope, ...limits });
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
  /** SDK names and versions seen per environment in the last 30 days (ROL-439). */
  sdkVersions = (key = this.cfg.project!) => this.req("GET", `/projects/${encodeURIComponent(key)}/sdk-versions`);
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
  // Project and environment access (ROL-25)
  projectAccess = () => this.req<any>("GET", `/projects/${this.project}/access`);
  setProjectRestricted = (restricted: boolean) => this.req<any>("PATCH", `/projects/${this.project}/access`, { restricted });
  setProjectMemberRole = (userId: string, role: "admin" | "developer" | "viewer") =>
    this.req<any>("PUT", `/projects/${this.project}/access/members/${encodeURIComponent(userId)}`, { role });
  removeProjectMember = (userId: string) => this.req<any>("DELETE", `/projects/${this.project}/access/members/${encodeURIComponent(userId)}`);
  /** editors null = everyone who can change the project; a list of user ids = only those people (and project admins). */
  setEnvironmentEditors = (env: string, editors: string[] | null) =>
    this.req<any>("PUT", `/projects/${this.project}/environments/${encodeURIComponent(env)}/access`, { editors });

  flags = (q?: { q?: string; tag?: string; group?: string }) => {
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
  toggle = (flag: string, enabled: boolean, env?: string, reason?: string, requestApproval?: boolean) => this.req("POST", `${this.envPath(flag, env)}/toggle`, { enabled, reason, ...(requestApproval ? { requestApproval } : {}) });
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

  // Segments (ROL-349): per environment
  private segPath = (env?: string) => `/projects/${this.project}/environments/${encodeURIComponent(env ?? this.environment)}/segments`;
  segments = (env?: string) => this.req<any[]>("GET", this.segPath(env));
  segment = (key: string, env?: string) => this.req<any>("GET", `${this.segPath(env)}/${encodeURIComponent(key)}`);
  /** Creates or replaces a segment: fields you leave out are cleared. */
  putSegment = (key: string, seg: { name?: string; description?: string; included?: string[]; excluded?: string[]; rules?: unknown[]; reason?: string }, env?: string) =>
    this.req<any>("PUT", `${this.segPath(env)}/${encodeURIComponent(key)}`, seg);
  deleteSegment = (key: string, env?: string, reason?: string) =>
    this.req("DELETE", `${this.segPath(env)}/${encodeURIComponent(key)}${reason ? `?reason=${encodeURIComponent(reason)}` : ""}`);
  // Flag groups (ROL-589), Pro plan and up. A flag is in one group at most; a group has a kill switch per environment.
  private groupPath = (key: string) => `/projects/${this.project}/flag-groups/${encodeURIComponent(key)}`;
  flagGroups = () => this.req<any[]>("GET", `/projects/${this.project}/flag-groups`);
  flagGroup = (key: string) => this.req<any>("GET", this.groupPath(key));
  createFlagGroup = (input: { key: string; name?: string; description?: string; flags?: string[] }) => this.req<any>("POST", `/projects/${this.project}/flag-groups`, input);
  updateFlagGroup = (key: string, patch: { name?: string; description?: string; addFlags?: string[]; removeFlags?: string[] }) => this.req<any>("PATCH", this.groupPath(key), patch);
  /** Deletes the group and keeps its flags. */
  deleteFlagGroup = (key: string) => this.req<any>("DELETE", this.groupPath(key));
  /** The group's kill switch: every flag in it serves its off variation in the environment until the group is restored. */
  killFlagGroup = (key: string, input: { reason: string; dryRun?: boolean }, env?: string) =>
    this.req<any>("POST", `${this.groupPath(key)}/environments/${encodeURIComponent(env ?? this.environment)}/kill`, input);
  restoreFlagGroup = (key: string, input: { reason?: string; dryRun?: boolean } = {}, env?: string) =>
    this.req<any>("POST", `${this.groupPath(key)}/environments/${encodeURIComponent(env ?? this.environment)}/restore`, input);

  /** The products in the dashboard's menu, and whether this org can use each one. */
  products = () => this.req<{ key: string; name: string; beta: boolean; access: boolean }[]>("GET", "/me/products");

  // Vigil (monitoring) and Airlock (sign-in), in beta (ROL-622). Everything belongs to one environment.
  private envRoot = (product: "vigil" | "auth") => `/projects/${this.project}/environments/${encodeURIComponent(this.environment)}/${product}`;
  private vigil = <T = any>(method: string, path: string, body?: unknown) => this.req<T>(method, `${this.envRoot("vigil")}${path}`, body);
  private query = (q: Record<string, unknown>) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();
    return qs ? `?${qs}` : "";
  };
  vigilOverview = () => this.vigil("GET", "/overview");
  vigilLogs = (q: { service?: string; level?: string; q?: string; hours?: number; limit?: number; issueId?: number; before?: number } = {}) => this.vigil("GET", `/logs${this.query(q)}`);
  vigilErrors = (q: { status?: string; sort?: string; q?: string; service?: string } = {}) => this.vigil("GET", `/issues${this.query(q)}`);
  vigilError = (id: number) => this.vigil("GET", `/issues/${id}`);
  vigilSetError = (id: number, status: "open" | "resolved" | "ignored") => this.vigil("PATCH", `/issues/${id}`, { status });
  vigilAlerts = () => this.vigil<any[]>("GET", "/alerts");
  /** subject: a firing alert's `key` from the overview. */
  vigilAck = (ruleId: number, subject: string, on = true) => this.vigil("POST", "/alerts/ack", { ruleId, subject, on });
  vigilChecks = () => this.vigil<any[]>("GET", "/checks");
  vigilDeleteCheck = (id: number) => this.vigil("DELETE", `/checks/${id}`);
  /** Creates a check, or with an id changes only what you pass. The API replaces the whole check, so this reads it first. */
  vigilPatchCheck = async (id: number | undefined, patch: { name?: string; url?: string; contains?: string; expectStatus?: number[]; host?: string; port?: number; intervalSeconds?: number; enabled?: boolean }) => {
    const { name, intervalSeconds, enabled, ...config } = patch;
    const old = id === undefined ? undefined : (await this.vigilChecks()).find((c) => c.id === id);
    if (id !== undefined && !old) throw new ApiError(404, { message: `There's no check ${id} in "${this.environment}".` });
    const kind = config.url ? "http" : config.host ? "tcp" : old?.kind;
    if (!kind) throw new Error("Give a url, or a host and a port.");
    return this.vigil(old ? "PUT" : "POST", old ? `/checks/${id}` : "/checks", {
      name: name ?? old?.name, kind, config: { ...(old?.kind === kind ? old?.config : {}), ...config }, intervalSeconds: intervalSeconds ?? old?.intervalSeconds, enabled: enabled ?? old?.enabled,
    });
  };
  vigilRules = () => this.vigil<any[]>("GET", "/rules");
  vigilDeleteRule = (id: number) => this.vigil("DELETE", `/rules/${id}`);
  /** minutes: 0 turns the rule's messages back on. */
  vigilMuteRule = (id: number, minutes: number) => this.vigil("POST", `/rules/${id}/mute`, { minutes });
  /** Creates a rule, or with an id changes only what you pass. */
  vigilPatchRule = async (id: number | undefined, patch: Record<string, unknown>) => {
    const { name, kind: newKind, channelIds, repeatMinutes, enabled, ...config } = patch;
    const old = id === undefined ? undefined : (await this.vigilRules()).find((r) => r.id === id);
    if (id !== undefined && !old) throw new ApiError(404, { message: `There's no rule ${id} in "${this.environment}".` });
    const kind = newKind ?? old?.kind;
    return this.vigil(old ? "PUT" : "POST", old ? `/rules/${id}` : "/rules", {
      name: name ?? old?.name, kind, config: { ...(old?.kind === kind ? old?.config : {}), ...config }, channelIds: channelIds ?? old?.channelIds, repeatMinutes: repeatMinutes ?? old?.repeatMinutes, enabled: enabled ?? old?.enabled,
    });
  };
  vigilChannels = () => this.vigil<any[]>("GET", "/channels");
  vigilTestChannel = (id: number) => this.vigil<{ ok: boolean; detail: string }>("POST", `/channels/${id}/test`);

  private auth = <T = any>(method: string, path = "", body?: unknown) => this.req<T>(method, `${this.envRoot("auth")}${path}`, body);
  airlock = () => this.auth("GET");
  airlockSetUp = (name: string) => this.auth("POST", "", { name });
  airlockUpdate = (patch: Record<string, unknown>) => this.auth("PATCH", "", patch);
  airlockUsers = (q: { q?: string; limit?: number; offset?: number } = {}) => this.auth("GET", `/users${this.query(q)}`);
  airlockUser = (id: string) => this.auth("GET", `/users/${encodeURIComponent(id)}`);
  airlockBlockUser = (id: string, blocked: boolean) => this.auth("PATCH", `/users/${encodeURIComponent(id)}`, { blocked });
  airlockSignOutUser = (id: string) => this.auth("POST", `/users/${encodeURIComponent(id)}/sign-out`);
  airlockInvites = () => this.auth("GET", "/invites");
  /** Invites people by email, or makes a code. Agents can only make codes. */
  airlockInvite = (input: { emails?: string[]; code?: string; maxUses?: number; note?: string; offerId?: string; expiresAt?: string | null }) => this.auth("POST", "/invites", input);
  airlockDeleteInvite = (id: string) => this.auth("DELETE", `/invites/${encodeURIComponent(id)}`);
  airlockOffers = () => this.auth<any[]>("GET", "/offers");
  airlockCreateOffer = (offer: Record<string, unknown>) => this.auth("POST", "/offers", offer);
  airlockUpdateOffer = (id: string, patch: Record<string, unknown>) => this.auth("PATCH", `/offers/${encodeURIComponent(id)}`, patch);
  airlockGiveOffer = (id: string, email: string) => this.auth("POST", `/offers/${encodeURIComponent(id)}/give`, { email });
  airlockKeys = () => this.auth<any[]>("GET", "/keys");
  airlockCreateKey = (name: string) => this.auth("POST", "/keys", { name });
  airlockRevokeKey = (id: string) => this.auth("DELETE", `/keys/${encodeURIComponent(id)}`);
  airlockEvents = () => this.auth<any[]>("GET", "/events");

  history = (flag: string, limit = 50) => this.req<any[]>("GET", `/projects/${this.project}/flags/${encodeURIComponent(flag)}/history?limit=${limit}`);
  stats = (flag: string, days = 30) => this.req("GET", `/projects/${this.project}/flags/${encodeURIComponent(flag)}/stats?days=${days}`);
  insights = () => this.req("GET", `/projects/${this.project}/insights`);
  projectSettings = (patch: Record<string, unknown>) => this.req("PATCH", `/projects/${this.project}/settings`, patch);
  staleFlags = (days?: number) => this.req<any[]>("GET", `/projects/${this.project}/stale-flags${days !== undefined ? `?days=${days}` : ""}`);
  audit = (limit = 20) => this.req<any[]>("GET", `/projects/${this.project}/audit?limit=${limit}`);
  changeRequests = () => this.req<any[]>("GET", `/projects/${this.project}/change-requests`);
  review = (id: string, decision: "approve" | "reject") => this.req("POST", `/change-requests/${encodeURIComponent(id)}/${decision}`);
  // Scheduled changes (ROL-355). runAt: ISO-8601 with a zone ("2026-12-22T14:00:00Z") or epoch ms; stored and sent in UTC.
  scheduleChange = (flag: string, change: Record<string, unknown>, runAt: string | number, opts: { env?: string; reason?: string; timezone?: string } = {}) =>
    this.req("POST", `${this.envPath(flag, opts.env)}/scheduled-changes`, { change, runAt, reason: opts.reason, timezone: opts.timezone });
  scheduledChanges = (q: { status?: string; flag?: string; environment?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
    return this.req<any[]>("GET", `/projects/${this.project}/scheduled-changes${qs ? `?${qs}` : ""}`);
  };
  scheduledChange = (id: string) => this.req("GET", `/projects/${this.project}/scheduled-changes/${encodeURIComponent(id)}`);
  updateScheduledChange = (id: string, patch: { runAt?: string | number; reason?: string; timezone?: string | null; change?: Record<string, unknown> }) =>
    this.req("PATCH", `/projects/${this.project}/scheduled-changes/${encodeURIComponent(id)}`, patch);
  cancelScheduledChange = (id: string) => this.req("DELETE", `/projects/${this.project}/scheduled-changes/${encodeURIComponent(id)}`);
  reviewScheduledChange = (id: string, decision: "approve" | "reject") =>
    this.req("POST", `/projects/${this.project}/scheduled-changes/${encodeURIComponent(id)}/${decision}`);
  // Approval policies (ROL-27): how many approvals an environment's change requests need and who gives them. Team and up.
  approvalPolicy = (env: string) => this.req("GET", `/projects/${this.project}/environments/${encodeURIComponent(env)}/approval-policy`);
  setApprovalPolicy = (env: string, patch: Record<string, unknown>) => this.req("PUT", `/projects/${this.project}/environments/${encodeURIComponent(env)}/approval-policy`, patch);
  resetApprovalPolicy = (env: string) => this.req("DELETE", `/projects/${this.project}/environments/${encodeURIComponent(env)}/approval-policy`);

  experiments = () => this.req<any[]>("GET", `/projects/${this.project}/experiments`);
  createExperiment = (input: Record<string, unknown>) => this.req("POST", `/projects/${this.project}/experiments`, input);
  experimentAction = (key: string, action: "start" | "stop") => this.req("POST", `/projects/${this.project}/experiments/${encodeURIComponent(key)}/${action}`);
  results = (key: string) => this.req("GET", `/projects/${this.project}/experiments/${encodeURIComponent(key)}/results`);
}
