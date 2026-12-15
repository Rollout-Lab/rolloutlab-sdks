import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type AgentTarget = "claude" | "grok" | "cursor" | "codex" | "agents-md";
export const ALL_TARGETS: AgentTarget[] = ["claude", "grok", "cursor", "codex", "agents-md"];

const MCP_ENTRY = { command: "npx", args: ["-y", "rolloutlab@latest", "mcp"] };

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

function writeJsonMerge(path: string, mutate: (cur: any) => any) {
  const cur = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(mutate(cur), null, 2) + "\n");
}

/**
 * Wire a repo up for coding agents. Never writes tokens into the repo: agents read
 * ROLLOUTLAB_TOKEN from the environment (or ~/.config/rolloutlab/config.json).
 */
export function initRepo(root: string, opts: { project: string; environment?: string; url?: string; targets?: AgentTarget[] }) {
  const targets = opts.targets ?? ALL_TARGETS;
  const written: string[] = [];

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
  if (targets.includes("grok")) appendToml(".grok/config.toml", "Grok Build");
  if (targets.includes("codex")) appendToml(".codex/config.toml", "Codex");

  if (targets.includes("agents-md")) {
    const p = join(root, "AGENTS.md");
    const cur = existsSync(p) ? readFileSync(p, "utf8") : "# Agent instructions\n";
    const next = cur.includes("<!-- rolloutlab:start -->")
      ? cur.replace(/<!-- rolloutlab:start -->[\s\S]*<!-- rolloutlab:end -->\n?/, AGENTS_MD_SECTION)
      : `${cur.trimEnd()}\n\n${AGENTS_MD_SECTION}`;
    writeFileSync(p, next);
    written.push("AGENTS.md (read by Claude Code, Codex, Grok Build and others)");
  }
  return written;
}
