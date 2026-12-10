import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface Config {
  url: string;
  token?: string;
  /** Restricted token the MCP server uses, so agents can't change protected environments without approval. */
  agentToken?: string;
  org?: string;
  project?: string;
  environment?: string;
  /** Name of the coding agent driving the CLI, sent as X-Rolloutlab-Agent for the audit log. */
  agent?: string;
}

export const userConfigPath = () =>
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "rolloutlab", "config.json");

/** Walk up from cwd to find a repo-level .rolloutlab.json (project/env defaults; never a token). */
export function findRepoConfig(start = process.cwd()): { path: string; data: Partial<Config> } | undefined {
  let dir = resolve(start);
  for (;;) {
    const p = join(dir, ".rolloutlab.json");
    if (existsSync(p)) return { path: p, data: JSON.parse(readFileSync(p, "utf8")) };
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function detectAgent(): string | undefined {
  const e = process.env;
  if (e.ROLLOUTLAB_AGENT) return e.ROLLOUTLAB_AGENT;
  if (e.CLAUDECODE || e.CLAUDE_CODE_ENTRYPOINT) return "claude-code";
  if (e.GROK_HOME || e.GROK_SESSION_ID || e.GROK_BUILD) return "grok-build";
  if (e.CURSOR_TRACE_ID || e.CURSOR_AGENT) return "cursor";
  if (e.CODEX_SANDBOX || e.CODEX_HOME) return "codex";
  return undefined;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const user = existsSync(userConfigPath()) ? (JSON.parse(readFileSync(userConfigPath(), "utf8")) as Partial<Config>) : {};
  const repo = findRepoConfig()?.data ?? {};
  const env: Partial<Config> = {
    url: process.env.ROLLOUTLAB_URL,
    token: process.env.ROLLOUTLAB_TOKEN,
    project: process.env.ROLLOUTLAB_PROJECT,
    environment: process.env.ROLLOUTLAB_ENVIRONMENT,
  };
  const clean = (o: Partial<Config>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));
  return {
    url: "https://api.rolloutlab.dev",
    agent: detectAgent(),
    ...clean(user),
    ...clean(repo),
    ...clean(env),
    ...clean(overrides),
  } as Config;
}

export function saveUserConfig(patch: Partial<Config>) {
  const p = userConfigPath();
  const cur = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ ...cur, ...patch }, null, 2) + "\n", { mode: 0o600 });
  return p;
}
