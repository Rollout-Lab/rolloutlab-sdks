import { createServer } from "node:http";
import { hostname } from "node:os";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

/**
 * Browser sign-in for the CLI: listen on 127.0.0.1, open the Rollout Lab sign-in page, and wait for the
 * server to redirect back with a human token (for the CLI) and an agent token (for the MCP server).
 */
export async function browserLogin(baseUrl: string, opts: { open?: (url: string) => void; timeoutMs?: number } = {}) {
  const state = randomBytes(16).toString("hex");
  return new Promise<{ token: string; agentToken: string; org: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const token = u.searchParams.get("token");
      const agentToken = u.searchParams.get("agent_token");
      const org = u.searchParams.get("org") ?? "";
      const ok = u.searchParams.get("state") === state && token && agentToken;
      res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
      res.end(ok
        ? "<!doctype html><title>Signed in</title><body style=\"font:16px system-ui;padding:40px\"><h1>You're signed in to Rollout Lab.</h1><p>You can close this tab and go back to your terminal.</p>"
        : "<!doctype html><title>Sign-in failed</title><body style=\"font:16px system-ui;padding:40px\"><h1>Sign-in didn't complete.</h1><p>Run <code>rolloutlab login</code> again.</p>");
      clearTimeout(timer);
      server.close();
      if (ok) resolve({ token: token!, agentToken: agentToken!, org });
      else reject(new Error("sign-in failed: the response didn't match this login attempt"));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("timed out waiting for sign-in (5 minutes). Run rolloutlab login again."));
    }, opts.timeoutMs ?? 300_000);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      const url = new URL("/auth/login", baseUrl);
      url.searchParams.set("cli_port", String(port));
      url.searchParams.set("cli_state", state);
      url.searchParams.set("cli_name", hostname().split(".")[0]!.slice(0, 60));
      console.log(`Opening your browser to sign in…\nIf it doesn't open, visit:\n  ${url}\n`);
      (opts.open ?? openBrowser)(url.toString());
    });
  });
}

function openBrowser(url: string) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    /* the URL is printed above */
  }
}
