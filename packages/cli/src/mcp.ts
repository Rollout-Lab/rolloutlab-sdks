import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Api } from "./api.js";
import { loadConfig, type Config } from "./config.js";
import { scanReport } from "./scan.js";
import { detectProjects } from "./detect.js";
import { createMcpServer } from "./tools.js";

/** Builds the local MCP server. Exported for tests; `rolloutlab mcp` runs it over stdio. */
export function buildMcpServer(baseCfg: Config = loadConfig(), fetchImpl?: typeof fetch, products: string[] = []) {
  return createMcpServer(baseCfg, fetchImpl, { scan: scanReport, detect: detectProjects, products });
}

/**
 * The products in beta this org can use (ROL-622). Without an answer within three seconds the server starts with the flag
 * tools alone: being offline or signed out must not keep it from starting.
 */
export async function betaProducts(cfg: Config, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  if (!cfg.token) return [];
  try {
    const quick = ((input, init) => fetchImpl(input, { ...init, signal: AbortSignal.timeout(3000) })) as typeof fetch;
    return (await new Api(cfg, quick).products()).filter((p) => p.beta && p.access).map((p) => p.key);
  } catch {
    return [];
  }
}

export async function runMcp() {
  const cfg = loadConfig();
  // Agents get the agent token from `rolloutlab login` unless ROLLOUTLAB_TOKEN is set explicitly.
  if (!process.env.ROLLOUTLAB_TOKEN && cfg.agentToken) cfg.token = cfg.agentToken;
  const server = buildMcpServer(cfg, undefined, await betaProducts(cfg));
  await server.connect(new StdioServerTransport());
}
