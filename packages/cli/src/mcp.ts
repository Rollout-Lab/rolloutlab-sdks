import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, type Config } from "./config.js";
import { scanReport } from "./scan.js";
import { detectProjects } from "./detect.js";
import { createMcpServer } from "./tools.js";

/** Builds the local MCP server. Exported for tests; `rolloutlab mcp` runs it over stdio. */
export function buildMcpServer(baseCfg: Config = loadConfig(), fetchImpl?: typeof fetch) {
  return createMcpServer(baseCfg, fetchImpl, { scan: scanReport, detect: detectProjects });
}

export async function runMcp() {
  const cfg = loadConfig();
  // Agents get the agent token from `rolloutlab login` unless ROLLOUTLAB_TOKEN is set explicitly.
  if (!process.env.ROLLOUTLAB_TOKEN && cfg.agentToken) cfg.token = cfg.agentToken;
  const server = buildMcpServer(cfg);
  await server.connect(new StdioServerTransport());
}
