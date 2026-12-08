import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface AuthConfig {
  tenantId: string;
  clientId: string;
  /** Entra object IDs allowed to call Patchbay. */
  owners: string[];
  /** Public base URL, e.g. https://patchbay.example.com */
  publicUrl: string;
  /** Overridable for tests; defaults to the tenant's Entra signing keys. */
  jwks?: JWTVerifyGetKey;
}

/** Returns undefined when no auth is configured (local mode). */
export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig | undefined {
  const { AUTH_TENANT_ID, AUTH_CLIENT_ID, AUTH_OWNERS, PUBLIC_URL } = env;
  const values = [AUTH_TENANT_ID, AUTH_CLIENT_ID, AUTH_OWNERS, PUBLIC_URL];
  if (values.every((v) => !v)) return undefined;
  if (!AUTH_TENANT_ID || !AUTH_CLIENT_ID || !AUTH_OWNERS || !PUBLIC_URL) {
    throw new Error("Set all of AUTH_TENANT_ID, AUTH_CLIENT_ID, AUTH_OWNERS and PUBLIC_URL, or none.");
  }
  const owners = AUTH_OWNERS.split(",").map((o) => o.trim()).filter(Boolean);
  return { tenantId: AUTH_TENANT_ID, clientId: AUTH_CLIENT_ID, owners, publicUrl: PUBLIC_URL.replace(/\/+$/, "") };
}

const entra = (c: AuthConfig) => `https://login.microsoftonline.com/${c.tenantId}`;
const apiScope = (c: AuthConfig) => `api://${c.clientId}/mcp`;
// What Patchbay asks Entra for, whatever the client requested.
const upstreamScope = (c: AuthConfig) => `${apiScope(c)} offline_access`;

export function protectedResourceMetadata(c: AuthConfig) {
  return {
    resource: `${c.publicUrl}/mcp`,
    authorization_servers: [c.publicUrl],
    scopes_supported: [apiScope(c)],
    bearer_methods_supported: ["header"],
  };
}

// Patchbay presents itself as the authorization server and forwards to Entra,
// because Entra v2 rejects the RFC 8707 `resource` parameter MCP clients send.
export function authorizationServerMetadata(c: AuthConfig) {
  return {
    issuer: c.publicUrl,
    authorization_endpoint: `${c.publicUrl}/authorize`,
    token_endpoint: `${c.publicUrl}/token`,
    registration_endpoint: `${c.publicUrl}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [apiScope(c)],
  };
}

export function authorizeRedirect(c: AuthConfig, url: URL): string {
  const params = new URLSearchParams(url.searchParams);
  params.delete("resource");
  params.set("client_id", c.clientId);
  params.set("scope", upstreamScope(c));
  return `${entra(c)}/oauth2/v2.0/authorize?${params}`;
}

export async function proxyToken(c: AuthConfig, body: string): Promise<Response> {
  const params = new URLSearchParams(body);
  params.delete("resource");
  params.set("client_id", c.clientId);
  params.set("scope", upstreamScope(c));
  return fetch(`${entra(c)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params,
  });
}

// Stub for dynamic client registration: Entra has none, so every client gets
// the one pre-registered public client. Owner checks still apply to its tokens.
export function registerClient(c: AuthConfig, body: string) {
  let redirectUris: unknown = [];
  try {
    redirectUris = (JSON.parse(body) as { redirect_uris?: unknown }).redirect_uris ?? [];
  } catch {
    // Ignore malformed bodies; the response is the same either way.
  }
  return {
    client_id: c.clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    redirect_uris: redirectUris,
  };
}

export class AuthError extends Error {
  constructor(readonly status: 401 | 403, message: string) {
    super(message);
  }
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

export async function verifyRequest(c: AuthConfig, req: IncomingMessage): Promise<AuthInfo> {
  const header = req.headers.authorization ?? "";
  const token = /^Bearer (.+)$/i.exec(header)?.[1];
  if (!token) throw new AuthError(401, "Missing bearer token");

  let jwks = c.jwks ?? jwksCache.get(c.tenantId);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${entra(c)}/discovery/v2.0/keys`));
    jwksCache.set(c.tenantId, jwks);
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwks, {
      issuer: `${entra(c)}/v2.0`,
      audience: [c.clientId, `api://${c.clientId}`],
    }));
  } catch {
    throw new AuthError(401, "Invalid token");
  }

  const scopes = typeof payload.scp === "string" ? payload.scp.split(" ") : [];
  if (!scopes.includes("mcp")) throw new AuthError(403, "Missing mcp scope");
  const oid = typeof payload.oid === "string" ? payload.oid : "";
  if (!c.owners.includes(oid)) throw new AuthError(403, "Not an owner");

  return {
    token,
    clientId: String(payload.azp ?? ""),
    scopes,
    expiresAt: payload.exp,
    extra: { oid, name: payload.name, username: payload.preferred_username },
  };
}

export function sendAuthError(c: AuthConfig, res: ServerResponse, err: AuthError): void {
  const metadata = `${c.publicUrl}/.well-known/oauth-protected-resource`;
  const challenge =
    err.status === 401
      ? `Bearer resource_metadata="${metadata}"`
      : `Bearer error="insufficient_scope", resource_metadata="${metadata}"`;
  res.writeHead(err.status, { "www-authenticate": challenge, "content-type": "application/json" });
  res.end(JSON.stringify({ error: err.message }));
}
