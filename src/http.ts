import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  AuthError,
  authorizationServerMetadata,
  authorizeRedirect,
  protectedResourceMetadata,
  proxyToken,
  registerClient,
  sendAuthError,
  verifyRequest,
  type AuthConfig,
} from "./auth.js";
import { createServer } from "./server.js";
import type { Config } from "./config.js";
import { version } from "./version.js";

const MAX_BODY = 64 * 1024;

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function handleMcp(config: Config, req: IncomingMessage & { auth?: AuthInfo }, res: ServerResponse): Promise<void> {
  // Stateless: a fresh server and transport per request.
  const server = createServer(config);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

/** Without auth config, only /mcp is served and nothing is checked (local mode). */
export function createHttpHandler(auth?: AuthConfig, config: Config = { connections: new Map() }): RequestListener {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;
    try {
      if (url.pathname === "/mcp") {
        if (auth) (req as IncomingMessage & { auth?: AuthInfo }).auth = await verifyRequest(auth, req);
        return await handleMcp(config, req, res);
      }
      if (route === "GET /healthz") return json(res, 200, { ok: true, version });
      if (!auth) return json(res, 404, { error: "Not found" });

      switch (route) {
        case "GET /.well-known/oauth-protected-resource":
        case "GET /.well-known/oauth-protected-resource/mcp":
          return json(res, 200, protectedResourceMetadata(auth));
        case "GET /.well-known/oauth-authorization-server":
        case "GET /.well-known/openid-configuration":
          return json(res, 200, authorizationServerMetadata(auth));
        case "GET /authorize":
          res.writeHead(302, { location: authorizeRedirect(auth, url) }).end();
          return;
        case "POST /token": {
          const upstream = await proxyToken(auth, await readBody(req));
          res.writeHead(upstream.status, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(await upstream.text());
          return;
        }
        case "POST /register":
          return json(res, 201, registerClient(auth, await readBody(req)));
        default:
          return json(res, 404, { error: "Not found" });
      }
    } catch (err) {
      if (auth && err instanceof AuthError) {
        // A 401 without a token is the normal start of a sign-in; anything else helps debug access.
        if (err.message !== "Missing bearer token") console.warn(JSON.stringify({ auth: "denied", status: err.status, reason: err.message }));
        return sendAuthError(auth, res, err);
      }
      console.error(err);
      if (!res.headersSent) json(res, 500, { error: "Internal error" });
    }
  };
}
