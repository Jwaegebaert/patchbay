import { afterEach, expect, test, vi } from "vitest";
import { microsoftGraph } from "../src/plugs/microsoft-graph/index.js";

// No managed identity in tests: every Graph call gets a fixed token.
vi.mock("@azure/identity", () => ({
  ClientAssertionCredential: class {
    async getToken() {
      return { token: "test-token" };
    }
  },
  ManagedIdentityCredential: class {},
}));

afterEach(() => vi.unstubAllGlobals());

const graph = microsoftGraph.parseSettings({
  tenantId: "t",
  clientId: "22222222-2222-2222-2222-222222222222",
  mailboxes: ["info@club.example"],
  sites: ["https://club.sharepoint.com/sites/Board"],
});
const tools = microsoftGraph.tools;
const page = (value: unknown[], nextLink?: string) =>
  Response.json({ value, ...(nextLink && { "@odata.nextLink": nextLink }) });

test("unlisted mailboxes and sites are refused before calling Microsoft", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);

  await expect(tools.mail_read!(graph, { mailbox: "ceo@club.example", messageId: "1" } as never)).rejects.toThrow(/not allowed/);
  await expect(tools.list_items!(graph, { site: "https://club.sharepoint.com/sites/Other" } as never)).rejects.toThrow(/not allowed/);
  expect(fetch).not.toHaveBeenCalled();
});

test("a cursor carries only query parameters, so the next page stays in the same mailbox", async () => {
  const fetch = vi.fn(async () => page([], "https://graph.microsoft.com/v1.0/users('info%40club.example')/messages?$top=10&$skip=10"));
  vi.stubGlobal("fetch", fetch);

  const first = (await tools.mail_search!(graph, { mailbox: "info@club.example" } as never)) as { cursor: string };
  expect(first.cursor).toBe("$top=10&$skip=10");

  // Even a cursor crafted to look like another path only changes the query.
  await tools.mail_search!(graph, { mailbox: "info@club.example", cursor: "x=1/../../ceo@club.example/messages" } as never);
  const url = new URL(String(fetch.mock.calls.at(-1)?.[0 as never]));
  expect(url.pathname).toBe("/v1.0/users/info@club.example/messages");
});

test("throttled requests are retried", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "0" } }))
    .mockResolvedValueOnce(page([{ id: "m1" }]));
  vi.stubGlobal("fetch", fetch);

  const res = (await tools.mail_search!(graph, { mailbox: "info@club.example" } as never)) as { messages: { id: string }[] };

  expect(fetch).toHaveBeenCalledTimes(2);
  expect(res.messages.map((m) => m.id)).toEqual(["m1"]);
});

test("access errors point at the connection setup", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }, { status: 403 })));

  await expect(tools.mail_search!(graph, { mailbox: "info@club.example" } as never)).rejects.toThrow(/403: ErrorAccessDenied.*docs\/plugs\.md/);
});
