import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { createServer } from "../src/server.js";

test("ping answers pong", async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);

  const result = await client.callTool({ name: "ping", arguments: {} });

  expect(result.content).toEqual([{ type: "text", text: "pong" }]);
  await client.close();
});
