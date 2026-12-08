import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, expect, test } from "vitest";
import { authorizeRedirect, type AuthConfig } from "../src/auth.js";
import { createHttpHandler } from "../src/http.js";

const tenantId = "tenant-1";
const clientId = "client-1";
const owner = "owner-oid";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] });

let http: Server;
let base: string;
let config: AuthConfig;

beforeAll(async () => {
  http = createServer();
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  config = { tenantId, clientId, owners: [owner], publicUrl: base, jwks };
  http.on("request", createHttpHandler(config));
});
afterAll(() => http.close());

const token = (oid: string) =>
  new SignJWT({ oid, scp: "mcp", name: "Test Owner" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(`https://login.microsoftonline.com/${tenantId}/v2.0`)
    .setAudience(clientId)
    .setExpirationTime("5m")
    .sign(privateKey);

const listTools = (headers: Record<string, string>) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

test("a call without a token gets 401 pointing at the resource metadata", async () => {
  const res = await listTools({});
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toContain(`${base}/.well-known/oauth-protected-resource`);
});

test("a valid token for someone who is not an owner gets 403", async () => {
  const res = await listTools({ authorization: `Bearer ${await token("someone-else")}` });
  expect(res.status).toBe(403);
});

test("the owner can call whoami", async () => {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${await token(owner)}` } },
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);

  const result = await client.callTool({ name: "whoami", arguments: {} });

  expect(JSON.stringify(result.content)).toContain(owner);
  await client.close();
});

test("authorize drops the resource parameter and pins client and scope", () => {
  const url = new URL(`${base}/authorize?client_id=other&resource=${base}/mcp&scope=x&state=s&code_challenge=c`);
  const target = new URL(authorizeRedirect(config, url));

  expect(target.origin + target.pathname).toBe(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`);
  expect(target.searchParams.has("resource")).toBe(false);
  expect(target.searchParams.get("client_id")).toBe(clientId);
  expect(target.searchParams.get("scope")).toBe(`api://${clientId}/mcp offline_access`);
  expect(target.searchParams.get("state")).toBe("s");
  expect(target.searchParams.get("code_challenge")).toBe("c");
});
