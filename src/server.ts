import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import { consoleAudit, registerTools, type AuditSink } from "./tools.js";
import { version } from "./version.js";

export function createServer(config: Config = { connections: new Map() }, audit: AuditSink = consoleAudit): McpServer {
  const server = new McpServer({ name: "patchbay", version });

  server.registerTool(
    "ping",
    { description: "Check that Patchbay is reachable." },
    async () => ({ content: [{ type: "text", text: "pong" }] }),
  );

  server.registerTool(
    "whoami",
    { description: "Show which signed-in user Patchbay sees for this call." },
    async ({ authInfo }) => {
      const who = authInfo?.extra ?? { mode: "local, no auth" };
      return { content: [{ type: "text", text: JSON.stringify(who) }] };
    },
  );

  registerTools(server, config, audit);
  return server;
}
