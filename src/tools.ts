import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import type { Config } from "./config.js";

const top = z.number().int().min(1).max(25).optional().describe("Max items to return (default 10, max 25).");
const cursor = z.string().optional().describe("Value of `cursor` from a previous page.");
const mailbox = z.string().describe("Mailbox address; must be one listed for the connection.");
const site = z.string().describe("SharePoint site URL; must be one listed for the connection.");

/** Shared tools: same names and inputs for every plug that supports them. `connection` is added to each. */
export const toolDefs = {
  mail_search: {
    description: "Search or list messages in a mailbox, newest first when no query is given.",
    input: {
      mailbox,
      query: z.string().optional().describe("Search text (KQL), e.g. `from:someone subject:invoice`."),
      folder: z.string().optional().describe("Folder name or well-known name such as `inbox`, `sentitems`."),
      top,
      cursor,
    },
  },
  mail_read: {
    description: "Read one message, including its text body.",
    input: { mailbox, messageId: z.string() },
  },
  mail_thread: {
    description: "List the messages of one conversation, oldest first.",
    input: { mailbox, conversationId: z.string() },
  },
  calendar_list: {
    description: "List calendar events in a time range (default: the next 14 days). Times are UTC.",
    input: {
      mailbox,
      start: z.string().optional().describe("ISO 8601 start, e.g. 2026-11-15T00:00:00Z."),
      end: z.string().optional().describe("ISO 8601 end."),
      top,
      cursor,
    },
  },
  files_search: {
    description: "Search files by name and content in the document libraries of a site.",
    input: { site, query: z.string(), top },
  },
  files_list: {
    description: "List the document libraries of a site, or the children of a folder in one.",
    input: {
      site,
      driveId: z.string().optional().describe("Library ID; omit to list libraries."),
      itemId: z.string().optional().describe("Folder ID; omit for the library root."),
      top,
      cursor,
    },
  },
  files_read: {
    description: "Read a file's metadata and, for text formats, its content.",
    input: { site, driveId: z.string(), itemId: z.string() },
  },
  list_items: {
    description: "List the lists of a site, or the items of one list.",
    input: {
      site,
      list: z.string().optional().describe("List ID or title; omit to list lists."),
      top,
      cursor,
    },
  },
} as const;

export type ToolName = keyof typeof toolDefs;
export type ToolArgs<N extends ToolName> = z.infer<z.ZodObject<(typeof toolDefs)[N]["input"]>>;

/** Thrown by plugs when a call is outside the connection's scope (e.g. an unlisted mailbox). */
export class Denied extends Error {}

export interface AuditEntry {
  user: string;
  connection: string;
  tool: string;
  target: string;
  result: "ok" | "denied" | "error";
}
export type AuditSink = (entry: AuditEntry) => void;
export const consoleAudit: AuditSink = (e) => console.log(JSON.stringify({ audit: true, ts: new Date().toISOString(), ...e }));

const MAX_OUTPUT = 40_000;
const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t.length > MAX_OUTPUT ? `${t.slice(0, MAX_OUTPUT)}\n[truncated]` : t }],
  isError,
});

export function registerTools(server: McpServer, config: Config, audit: AuditSink): void {
  const connections = [...config.connections.values()];

  server.registerTool(
    "connections_list",
    { description: "List the connections you can use, with their allowed tools and scope." },
    async () =>
      text(JSON.stringify(connections.map((c) => ({ connection: c.alias, plug: c.plugName, tools: c.tools, ...c.plug.describe(c.settings) })))),
  );

  for (const name of Object.keys(toolDefs) as ToolName[]) {
    if (!connections.some((c) => c.tools.includes(name))) continue;
    const def = toolDefs[name];
    server.registerTool(
      name,
      { description: def.description, inputSchema: { connection: z.string().describe("Connection alias, see connections_list."), ...def.input } },
      async (args: Record<string, unknown>, extra: { authInfo?: AuthInfo }) => {
        const { connection: alias, ...rest } = args as { connection: string } & Record<string, unknown>;
        const entry = {
          user: String(extra.authInfo?.extra?.oid ?? "local"),
          connection: alias,
          tool: name,
          target: String(rest.mailbox ?? rest.site ?? ""),
        };
        const conn = config.connections.get(alias);
        const handler = conn?.tools.includes(name) ? conn.plug.tools[name] : undefined;
        if (!conn || !handler) {
          audit({ ...entry, result: "denied" });
          return text(`Tool ${name} is not allowed on connection "${alias}".`, true);
        }
        try {
          const out = await handler(conn.settings, rest as never);
          audit({ ...entry, result: "ok" });
          return text(JSON.stringify(out));
        } catch (err) {
          audit({ ...entry, result: err instanceof Denied ? "denied" : "error" });
          return text(err instanceof Error ? err.message : "Tool failed", true);
        }
      },
    );
  }
}
