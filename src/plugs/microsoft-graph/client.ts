import { ClientAssertionCredential, ManagedIdentityCredential } from "@azure/identity";

export const GRAPH = "https://graph.microsoft.com/v1.0";
const TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;

export interface GraphTarget {
  tenantId: string;
  clientId: string;
}

let managedIdentity: ManagedIdentityCredential | undefined;
const credentials = new Map<string, ClientAssertionCredential>();

// The connection's app trusts Patchbay's managed identity (D9): its token is the client assertion.
function credential({ tenantId, clientId }: GraphTarget): ClientAssertionCredential {
  const key = `${tenantId}|${clientId}`;
  let cred = credentials.get(key);
  if (!cred) {
    cred = new ClientAssertionCredential(tenantId, clientId, async () => {
      const miClientId = process.env.AZURE_CLIENT_ID;
      managedIdentity ??= miClientId ? new ManagedIdentityCredential({ clientId: miClientId }) : new ManagedIdentityCredential();
      return (await managedIdentity.getToken("api://AzureADTokenExchange/.default")).token;
    });
    credentials.set(key, cred);
  }
  return cred;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET a Graph path (or full URL); returns parsed JSON, or text for non-JSON content. Retries throttling. */
export async function graphGet<T = Record<string, unknown>>(
  target: GraphTarget,
  pathOrUrl: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const { token } = await credential(target).getToken("https://graph.microsoft.com/.default");
  const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${GRAPH}${pathOrUrl}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if ([429, 503, 504].includes(res.status) && attempt < MAX_ATTEMPTS) {
      const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "", 10);
      await sleep(Math.min(Number.isNaN(retryAfter) ? attempt * 2 : retryAfter, 10) * 1000);
      continue;
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      const hint =
        res.status === 401 || res.status === 403
          ? " (Check the connection setup in docs/plugs.md. New Exchange scopes can take up to 2 hours to apply.)"
          : "";
      throw new Error(`Graph ${res.status}: ${body.error?.code ?? ""} ${body.error?.message ?? ""}`.trim() + hint);
    }
    return (res.headers.get("content-type")?.includes("json") ? res.json() : res.text()) as Promise<T>;
  }
}

/**
 * A page of results. The cursor handed to Claude is only the query string of Graph's nextLink:
 * the next request reuses `path`, which the caller built from checked input, so a cursor
 * cannot point at another mailbox or site.
 */
export async function graphPage(
  target: GraphTarget,
  path: string,
  cursor: string | undefined,
  headers: Record<string, string> = {},
): Promise<{ items: Record<string, unknown>[]; cursor?: string }> {
  const url = new URL(`${GRAPH}${path}`);
  if (cursor) url.search = cursor;
  const page = await graphGet<{ value: Record<string, unknown>[]; "@odata.nextLink"?: string }>(target, url.href, headers);
  const next = page["@odata.nextLink"];
  return { items: page.value, cursor: next ? new URL(next).search.slice(1) : undefined };
}
