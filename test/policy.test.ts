import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test, vi } from "vitest";
import { parseConfig, type Config } from "../src/config.js";
import { definePlug } from "../src/plugs/plug.js";
import type { AuditEntry } from "../src/tools.js";

test("the example config is valid", () => {
  const config = parseConfig(readFileSync("patchbay.example.yaml", "utf8"));
  expect([...config.connections.keys()]).toEqual(["club"]);
});

test.each([
  ["an unknown plug", "a: { plug: nope }", /unknown plug/],
  ["a tool the plug lacks", "a: { plug: microsoft-graph, tenantId: t, clientId: 22222222-2222-2222-2222-222222222222, tools: [rm_rf] }", /not supported/],
  ["bad plug settings", "a: { plug: microsoft-graph, tenantId: t, clientId: not-a-guid }", /clientId/],
  ["an unknown top-level key", "a: { plug: microsoft-graph }\nowners: []", /owners/],
])("config with %s is rejected", (_, connections, error) => {
  expect(() => parseConfig(`connections:\n  ${connections}`)).toThrow(error);
});

async function connect() {
  const mail_search = vi.fn(async () => ({ ok: true }));
  const mail_read = vi.fn(async () => ({ ok: true }));
  const fake = definePlug({ parseSettings: (r) => r, describe: () => ({}), tools: { mail_search, mail_read } });
  const config: Config = {
    connections: new Map([
      ["a", { alias: "a", plugName: "fake", plug: fake, tools: ["mail_search"], settings: { s: 1 } }],
      ["b", { alias: "b", plugName: "fake", plug: fake, tools: ["mail_read"], settings: {} }],
    ]),
  };
  const audit: AuditEntry[] = [];
  const { createServer } = await import("../src/server.js");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(config, (e) => audit.push(e)).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return { client, mail_search, audit };
}

test("denied calls never reach the plug and are audited", async () => {
  const { client, mail_search, audit } = await connect();

  const unknown = await client.callTool({ name: "mail_search", arguments: { connection: "zzz", mailbox: "x@y.z" } });
  const notAllowed = await client.callTool({ name: "mail_search", arguments: { connection: "b", mailbox: "x@y.z" } });

  expect(unknown.isError).toBe(true);
  expect(notAllowed.isError).toBe(true);
  expect(mail_search).not.toHaveBeenCalled();
  expect(audit.map((e) => `${e.connection}:${e.result}`)).toEqual(["zzz:denied", "b:denied"]);
});

test("allowed calls reach the plug without the connection argument", async () => {
  const { client, mail_search, audit } = await connect();

  const res = await client.callTool({ name: "mail_search", arguments: { connection: "a", mailbox: "x@y.z" } });

  expect(res.isError).toBeFalsy();
  expect(mail_search).toHaveBeenCalledWith({ s: 1 }, { mailbox: "x@y.z" });
  expect(audit).toEqual([{ user: "local", connection: "a", tool: "mail_search", target: "x@y.z", result: "ok" }]);
});
