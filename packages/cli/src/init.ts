import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type AgentTarget = "claude" | "grok" | "cursor" | "codex" | "vscode" | "zed" | "windsurf" | "agents-md";
export const ALL_TARGETS: AgentTarget[] = ["claude", "grok", "cursor", "codex", "vscode", "zed", "windsurf", "agents-md"];
/** Always written when no --agents list is given. VS Code, Zed and Windsurf are added when detected. */
export const DEFAULT_TARGETS: AgentTarget[] = ["claude", "grok", "cursor", "codex", "agents-md"];

const MCP_ENTRY = { command: "npx", args: ["-y", "rolloutlab@latest", "mcp"] };
/** VS Code's `.vscode/mcp.json` uses a `servers` key and a `type`. */
const VSCODE_ENTRY = { type: "stdio", ...MCP_ENTRY };

/** Windsurf only reads a global file, outside the repo. */
export function windsurfConfigPath(home = homedir()) {
  return join(home, ".codeium", "windsurf", "mcp_config.json");
}
export const WINDSURF_SNIPPET = JSON.stringify({ mcpServers: { rolloutlab: MCP_ENTRY } }, null, 2);
export const ZED_SNIPPET = JSON.stringify({ context_servers: { rolloutlab: MCP_ENTRY } }, null, 2);
export const CODEX_TRUST_NOTE = "Codex reads .codex/config.toml only in a trusted project: trust this folder when Codex asks, or run codex mcp add rolloutlab -- npx -y rolloutlab@latest mcp.";

export function parseTargets(list: string): AgentTarget[] {
  const targets = list.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = targets.filter((t) => !(ALL_TARGETS as string[]).includes(t));
  if (bad.length) throw new Error(`Unknown agent ${bad.map((b) => `"${b}"`).join(", ")}. Choose from: ${ALL_TARGETS.join(", ")}`);
  return targets as AgentTarget[];
}

/**
 * The tools to set up when no --agents list is given: the five we always write, plus VS Code and Zed
 * when the repo already has their folder, and Windsurf when it is installed on this machine.
 */
export function detectTargets(root: string, home = homedir()): AgentTarget[] {
  const found = [...DEFAULT_TARGETS];
  if (existsSync(join(root, ".vscode"))) found.splice(found.length - 1, 0, "vscode");
  if (existsSync(join(root, ".zed"))) found.splice(found.length - 1, 0, "zed");
  if (existsSync(join(home, ".codeium", "windsurf"))) found.splice(found.length - 1, 0, "windsurf");
  return found;
}

export type InitResult = {
  /** Files written or already set up, with the tool each one is for. */
  written: string[];
  /** Things the person should know or do by hand. */
  notes: string[];
  /** Set when Windsurf was asked for but its global file was not written: the caller may ask, then call writeWindsurf. */
  windsurf?: { path: string; snippet: string };
};

/** Add the server to Windsurf's global config, keeping every other server in it. */
export function writeWindsurf(path = windsurfConfigPath()) {
  writeJsonMerge(path, (cur) => ({ ...cur, mcpServers: { ...(cur.mcpServers ?? {}), rolloutlab: MCP_ENTRY } }));
  return path;
}

export const AGENTS_MD_SECTION = `<!-- rolloutlab:start -->
## Feature flags (Rollout Lab)

This repo uses [Rollout Lab](https://rolloutlab.dev) for feature flags and experiments.
The \`rolloutlab\` MCP server is configured for coding agents; the \`rolloutlab\` CLI works too.

- Ship risky or user-facing changes behind a flag. Create it with the \`create_flag\` tool
  (or \`npx rolloutlab flags create <key>\`); it starts OFF everywhere.
- Flag keys: lowercase kebab-case, namespaced by area — \`checkout.one-page\`, \`search.semantic\`.
- Keep the old code path as the fallback. Read flags through the SDK, never hard-code values.
  SDKs: \`@rolloutlab/js\` (JavaScript/TypeScript), \`rolloutlab\` on pub.dev (Flutter/Dart),
  \`rolloutlab.dev/go\` (Go), \`rolloutlab\` gem (Ruby), \`rolloutlab\` on PyPI (Python),
  \`RolloutLab\` Swift package (iOS/macOS), \`RolloutLab\` on NuGet (C#/.NET),
  \`dev.rolloutlab:rolloutlab-android\` (Kotlin Android), \`rolloutlab\` on crates.io (Rust),
  \`rolloutlab/rolloutlab\` on Packagist (PHP).
  Java/Kotlin servers: \`dev.rolloutlab:rolloutlab-java\` (Spring Boot: \`rolloutlab-spring-boot-starter\`).
- Roll out: development 100% → int → production 1% → 10% → 50% → 100%. Always give a reason.
- Production is protected: agent changes there become change requests a human approves.
- When a flag has served one variation to everyone for two weeks, remove it from code, then archive it
  (\`find_stale_flags\` + \`scan_code_references\`).
<!-- rolloutlab:end -->
`;

function readJson(path: string): any {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function writeJsonMerge(path: string, mutate: (cur: any) => any) {
  const cur = readJson(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(mutate(cur), null, 2) + "\n");
}

/**
 * Wire a repo up for coding agents. Never writes tokens into the repo: agents read
 * ROLLOUTLAB_TOKEN from the environment (or ~/.config/rolloutlab/config.json).
 */
export function initRepo(
  root: string,
  opts: { project: string; environment?: string; url?: string; targets?: AgentTarget[]; home?: string; writeGlobal?: boolean },
): InitResult {
  const home = opts.home ?? homedir();
  const targets = opts.targets ?? detectTargets(root, home);
  const written: string[] = [];
  const notes: string[] = [];
  let windsurf: InitResult["windsurf"];

  writeJsonMerge(join(root, ".rolloutlab.json"), (cur) => ({
    ...cur,
    project: opts.project,
    environment: opts.environment ?? cur.environment ?? "development",
    ...(opts.url ? { url: opts.url } : {}),
  }));
  written.push(".rolloutlab.json");

  if (targets.includes("claude")) {
    writeJsonMerge(join(root, ".mcp.json"), (cur) => ({ ...cur, mcpServers: { ...(cur.mcpServers ?? {}), rolloutlab: MCP_ENTRY } }));
    written.push(".mcp.json (Claude Code)");
  }
  if (targets.includes("cursor")) {
    writeJsonMerge(join(root, ".cursor", "mcp.json"), (cur) => ({ ...cur, mcpServers: { ...(cur.mcpServers ?? {}), rolloutlab: MCP_ENTRY } }));
    written.push(".cursor/mcp.json (Grok Build editor, formerly Cursor)");
  }
  const toml = `\n[mcp_servers.rolloutlab]\ncommand = "npx"\nargs = ["-y", "rolloutlab@latest", "mcp"]\n`;
  const appendToml = (rel: string, label: string) => {
    const p = join(root, rel);
    const cur = existsSync(p) ? readFileSync(p, "utf8") : "";
    if (!cur.includes("[mcp_servers.rolloutlab]")) {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, cur + toml);
    }
    written.push(`${rel} (${label})`);
  };
  if (targets.includes("grok")) appendToml(".grok/config.toml", "Grok Build CLI");
  if (targets.includes("codex")) {
    appendToml(".codex/config.toml", "Codex");
    notes.push(CODEX_TRUST_NOTE);
  }
  if (targets.includes("vscode")) {
    writeJsonMerge(join(root, ".vscode", "mcp.json"), (cur) => ({ ...cur, servers: { ...(cur.servers ?? {}), rolloutlab: VSCODE_ENTRY } }));
    written.push(".vscode/mcp.json (VS Code)");
  }
  if (targets.includes("zed")) {
    // Zed's settings.json allows comments and trailing commas. Rewriting such a file would lose them, so only
    // merge into plain JSON and otherwise print the snippet.
    const p = join(root, ".zed", "settings.json");
    let cur: any;
    try {
      cur = readJson(p);
    } catch {
      cur = undefined;
    }
    if (cur && typeof cur === "object" && !Array.isArray(cur)) {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, JSON.stringify({ ...cur, context_servers: { ...(cur.context_servers ?? {}), rolloutlab: MCP_ENTRY } }, null, 2) + "\n");
      written.push(".zed/settings.json (Zed)");
    } else {
      notes.push(`.zed/settings.json has comments or isn't plain JSON, so it was left alone. Add this to it:\n${ZED_SNIPPET}`);
    }
  }
  if (targets.includes("windsurf")) {
    const p = windsurfConfigPath(home);
    let already = false;
    let readable = true;
    try {
      already = !!readJson(p).mcpServers?.rolloutlab;
    } catch {
      readable = false;
    }
    if (already) written.push(`${p} (Windsurf, already set up)`);
    else if (!readable) notes.push(`${p} isn't valid JSON, so it was left alone. Add this to it:\n${WINDSURF_SNIPPET}`);
    else if (opts.writeGlobal) {
      writeWindsurf(p);
      written.push(`${p} (Windsurf)`);
    } else windsurf = { path: p, snippet: WINDSURF_SNIPPET };
  }

  if (targets.includes("agents-md")) {
    const p = join(root, "AGENTS.md");
    const cur = existsSync(p) ? readFileSync(p, "utf8") : "# Agent instructions\n";
    const next = cur.includes("<!-- rolloutlab:start -->")
      ? cur.replace(/<!-- rolloutlab:start -->[\s\S]*<!-- rolloutlab:end -->\n?/, AGENTS_MD_SECTION)
      : `${cur.trimEnd()}\n\n${AGENTS_MD_SECTION}`;
    writeFileSync(p, next);
    written.push("AGENTS.md (read by Claude Code, Codex, Grok Build and others)");
  }
  return { written, notes, ...(windsurf ? { windsurf } : {}) };
}
