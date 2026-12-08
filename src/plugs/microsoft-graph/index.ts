import { z } from "zod";
import { Denied } from "../../tools.js";
import { definePlug } from "../plug.js";
import { graphGet, graphPage, type GraphTarget } from "./client.js";

const settingsSchema = z.strictObject({
  tenantId: z.string().min(1).describe("Target tenant ID or domain."),
  clientId: z.guid().describe("App registration in the hosting tenant (D9)."),
  mailboxes: z.array(z.email()).default([]),
  sites: z.array(z.url()).default([]),
});
type Settings = z.infer<typeof settingsSchema> & GraphTarget;

const MSG_FIELDS = "id,subject,from,receivedDateTime,bodyPreview,conversationId,hasAttachments,isRead";
const FILE_FIELDS = "id,name,webUrl,size,lastModifiedDateTime,file,folder,parentReference";
const MAX_BODY = 20_000;
const MAX_FILE = 2 * 1024 * 1024;
const TEXT_EXT = /\.(txt|md|csv|json|xml|html?|ics|log|ya?ml)$/i;

const addr = (r: unknown) => (r as { emailAddress?: { name?: string; address?: string } } | undefined)?.emailAddress;
const message = (m: Record<string, unknown>) => ({
  id: m.id,
  subject: m.subject,
  from: addr(m.from),
  received: m.receivedDateTime,
  preview: m.bodyPreview,
  conversationId: m.conversationId,
  hasAttachments: m.hasAttachments,
  isRead: m.isRead,
});
const file = (f: Record<string, unknown>) => ({
  id: f.id,
  name: f.name,
  driveId: (f.parentReference as { driveId?: string } | undefined)?.driveId,
  folder: Boolean(f.folder),
  size: f.size,
  modified: f.lastModifiedDateTime,
  webUrl: f.webUrl,
});
const q = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]).toString();

function checkMailbox(s: Settings, mailbox: string): string {
  const found = s.mailboxes.find((m) => m.toLowerCase() === mailbox.toLowerCase());
  if (!found) throw new Denied(`Mailbox ${mailbox} is not allowed on this connection.`);
  return found;
}

const siteIds = new Map<string, string>();
async function checkSite(s: Settings, siteUrl: string): Promise<string> {
  const norm = (u: string) => u.replace(/\/+$/, "").toLowerCase();
  const found = s.sites.find((x) => norm(x) === norm(siteUrl));
  if (!found) throw new Denied(`Site ${siteUrl} is not allowed on this connection.`);
  const key = `${s.tenantId}|${norm(found)}`;
  let id = siteIds.get(key);
  if (!id) {
    const u = new URL(found);
    const path = u.pathname.replace(/\/+$/, "");
    id = (await graphGet<{ id: string }>(s, `/sites/${u.hostname}${path ? `:${path}` : ""}?$select=id`)).id;
    siteIds.set(key, id);
  }
  return id;
}

async function drives(s: Settings, siteId: string) {
  const res = await graphGet<{ value: { id: string; name: string; webUrl: string }[] }>(
    s,
    `/sites/${siteId}/drives?$select=id,name,webUrl`,
  );
  return res.value;
}

// /drives/{id} is not scoped to a site, so check the library belongs to an allowed site first.
async function checkDrive(s: Settings, siteUrl: string, driveId: string): Promise<void> {
  const siteId = await checkSite(s, siteUrl);
  if (!(await drives(s, siteId)).some((d) => d.id === driveId)) {
    throw new Denied(`Library ${driveId} is not part of site ${siteUrl}.`);
  }
}

export const microsoftGraph = definePlug<Settings>({
  parseSettings: (raw) => settingsSchema.parse(raw),
  describe: (s) => ({ mailboxes: s.mailboxes, sites: s.sites }),
  tools: {
    async mail_search(s, { mailbox, query, folder, top, cursor }) {
      const mb = checkMailbox(s, mailbox);
      const base = folder ? `/users/${mb}/mailFolders/${encodeURIComponent(folder)}/messages` : `/users/${mb}/messages`;
      const params = query
        ? { $select: MSG_FIELDS, $top: top ?? 10, $search: `"${query.replace(/"/g, "")}"` }
        : { $select: MSG_FIELDS, $top: top ?? 10, $orderby: "receivedDateTime desc" };
      const page = await graphPage(s, `${base}?${q(params)}`, cursor);
      return { messages: page.items.map(message), cursor: page.cursor };
    },

    async mail_read(s, { mailbox, messageId }) {
      const mb = checkMailbox(s, mailbox);
      const m = await graphGet(
        s,
        `/users/${mb}/messages/${encodeURIComponent(messageId)}?$select=${MSG_FIELDS},toRecipients,ccRecipients,body`,
        { prefer: 'outlook.body-content-type="text"' },
      );
      const body = String((m.body as { content?: string } | undefined)?.content ?? "");
      return {
        ...message(m),
        to: (m.toRecipients as unknown[] | undefined)?.map(addr),
        cc: (m.ccRecipients as unknown[] | undefined)?.map(addr),
        body: body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}\n[truncated]` : body,
      };
    },

    async mail_thread(s, { mailbox, conversationId }) {
      const mb = checkMailbox(s, mailbox);
      const filter = `conversationId eq '${conversationId.replace(/'/g, "''")}'`;
      const page = await graphPage(s, `/users/${mb}/messages?${q({ $select: MSG_FIELDS, $filter: filter, $top: 50 })}`, undefined);
      const messages = page.items.map(message);
      messages.sort((a, b) => String(a.received).localeCompare(String(b.received)));
      return { messages };
    },

    async calendar_list(s, { mailbox, start, end, top, cursor }) {
      const mb = checkMailbox(s, mailbox);
      const from = start ? new Date(start) : new Date();
      const to = end ? new Date(end) : new Date(from.getTime() + 14 * 86_400_000);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new Error("start and end must be ISO 8601 dates.");
      const params = {
        startDateTime: from.toISOString(),
        endDateTime: to.toISOString(),
        $select: "id,subject,start,end,location,organizer,isAllDay,webLink",
        $orderby: "start/dateTime",
        $top: top ?? 10,
      };
      const page = await graphPage(s, `/users/${mb}/calendarView?${q(params)}`, cursor);
      return {
        events: page.items.map((e) => ({
          id: e.id,
          subject: e.subject,
          start: (e.start as { dateTime?: string })?.dateTime,
          end: (e.end as { dateTime?: string })?.dateTime,
          allDay: e.isAllDay,
          location: (e.location as { displayName?: string })?.displayName,
          organizer: addr(e.organizer),
          webLink: e.webLink,
        })),
        cursor: page.cursor,
      };
    },

    async files_search(s, { site, query, top }) {
      const siteId = await checkSite(s, site);
      const term = encodeURIComponent(query.replace(/'/g, "''"));
      const results = [];
      for (const d of await drives(s, siteId)) {
        const res = await graphGet<{ value: Record<string, unknown>[] }>(
          s,
          `/drives/${d.id}/root/search(q='${term}')?${q({ $select: FILE_FIELDS, $top: top ?? 10 })}`,
        );
        results.push(...res.value.map((f) => ({ library: d.name, ...file(f) })));
      }
      return { files: results.slice(0, top ?? 10) };
    },

    async files_list(s, { site, driveId, itemId, top, cursor }) {
      if (!driveId) {
        const list = await drives(s, await checkSite(s, site));
        return { libraries: list.map((d) => ({ driveId: d.id, name: d.name, webUrl: d.webUrl })) };
      }
      await checkDrive(s, site, driveId);
      const item = itemId ? `items/${encodeURIComponent(itemId)}` : "root";
      const first = `/drives/${driveId}/${item}/children?${q({ $select: FILE_FIELDS, $top: top ?? 25 })}`;
      const page = await graphPage(s, first, cursor);
      return { files: page.items.map(file), cursor: page.cursor };
    },

    async files_read(s, { site, driveId, itemId }) {
      await checkDrive(s, site, driveId);
      const path = `/drives/${driveId}/items/${encodeURIComponent(itemId)}`;
      const meta = await graphGet(s, `${path}?$select=${FILE_FIELDS}`);
      const info = file(meta);
      const mime = String((meta.file as { mimeType?: string } | undefined)?.mimeType ?? "");
      const isText = mime.startsWith("text/") || TEXT_EXT.test(String(meta.name));
      if (info.folder) return { ...info, note: "This is a folder; use files_list." };
      if (!isText || Number(meta.size) > MAX_FILE) {
        return { ...info, note: "Content not returned: only text files up to 2 MB are read. Open webUrl instead." };
      }
      const content = String(await graphGet<string>(s, `${path}/content`));
      return { ...info, content: content.length > MAX_BODY ? `${content.slice(0, MAX_BODY)}\n[truncated]` : content };
    },

    async list_items(s, { site, list, top, cursor }) {
      const siteId = await checkSite(s, site);
      if (!list) {
        const res = await graphGet<{ value: Record<string, unknown>[] }>(s, `/sites/${siteId}/lists?$select=id,displayName,description,list,webUrl`);
        return {
          lists: res.value
            .filter((l) => !(l.list as { hidden?: boolean } | undefined)?.hidden)
            .map((l) => ({ id: l.id, name: l.displayName, description: l.description, webUrl: l.webUrl })),
        };
      }
      const first = `/sites/${siteId}/lists/${encodeURIComponent(list)}/items?${q({ $expand: "fields", $top: top ?? 10 })}`;
      const page = await graphPage(s, first, cursor);
      return {
        items: page.items.map((i) => ({
          id: i.id,
          webUrl: i.webUrl,
          fields: Object.fromEntries(Object.entries((i.fields as Record<string, unknown>) ?? {}).filter(([k]) => !k.startsWith("@odata"))),
        })),
        cursor: page.cursor,
      };
    },
  },
});
