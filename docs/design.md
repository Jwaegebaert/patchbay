# Design

## Problem

- Claude's official connectors hold one account each. A second Microsoft 365 tenant or Gmail account replaces the first.
- Many services (club platforms, niche SaaS) have no connector.
- Scheduled Claude tasks need stable, named access ("look in connection X, do Y") that works while your laptop is off.

## Shape

```
Claude (custom connector)
   │  MCP over HTTPS, OAuth (Entra ID of the hosting tenant)
   ▼
Patchbay (one container)
   auth → policy (connection + allowlist) → plug → service
   managed identity as credential (D9), one audit line per call
   │
   ├── microsoft-graph  → tenant "club"
   ├── microsoft-graph  → tenant "company"
   ├── gmail            → "personal-gmail" (planned)
   └── rest             → "some-saas" (later)
```

Request: Claude calls `mail_search { connection: "club", … }` → token checked (owner only) → connection exists and tool allowed? → plug gets a credential and calls the service → result trimmed, labelled with the connection, audit-logged.

## Tools

Shared tools per capability, so Claude sees the same names regardless of plug:

| Capability | Tools | Plugs |
|------------|-------|-------|
| mail | `mail_search`, `mail_read`, `mail_thread`, `mail_draft` (opt-in) | graph, gmail |
| calendar | `calendar_list` | graph |
| files | `files_search`, `files_list`, `files_read` | graph |
| lists | `list_items` | graph |
| meta | `connections_list` | all |

A plug may add plug-specific tools when a capability doesn't fit (`rest` plugs especially). All tools: `connection` required, paginated, size-limited output.

## Config

One YAML file, see [patchbay.example.yaml](../patchbay.example.yaml). It holds aliases, plug, identifiers, allowed tools and scope (mailboxes, sites), and **references** to credentials, never the credentials. Unlisted = denied. Invalid config = server won't start.

## Security

- Only the owner can call the server (OAuth + object-ID check).
- Allowlist enforced server-side. This matters for prompt injection: an email can't make Claude reach another connection or a write action. Pagination cursors carry only query parameters; the path always comes from checked input.
- Per-connection credentials; one leak exposes one connection.
- Microsoft: one app per connection, no stored secret (it trusts Patchbay's managed identity), app-only, scoped with Exchange RBAC for Applications and `Sites.Selected` (details in [plugs.md](plugs.md)).
- Audit log: who, connection, tool, target, result. No message bodies or tokens.
- Get agreement from each organisation before connecting it.

## Hosting

Azure Container Apps (consumption, scales to zero), a Basic container registry, one user-assigned managed identity and Log Analytics capped at 0.1 GB a day. A few euros a month for one user, mostly the registry. Key Vault comes with the first plug that needs a stored secret (`gmail`). `deploy.ps1` is the supported way to deploy (D12). Local mode serves `/mcp` on loopback without auth, for development.

## Roadmap

v1 is the `microsoft-graph` plug with the deploy scripts (D11).

| | Scope | Status |
|-|-------|--------|
| M0 | Scaffold, lint, test, local run | Done |
| M1 | Auth: Claude → OAuth → `whoami` on Container Apps, from claude.ai and a scheduled task | Done |
| M2 | Config, policy, audit, `connections_list`; tests prove denied calls never reach a plug | Done |
| M3 | `microsoft-graph` mail, scoped with Exchange RBAC | Done |
| M4 | Shared mailboxes, calendar, SharePoint files and lists (`Sites.Selected`) | Done in code; verify on a live tenant |
| M7 | Public release: README setup guide, a fresh fork deploys from the docs | v1 |
| M5 | `gmail` | After v1 |
| M6 | `rest` plug: a service is added with config only | After v1 |

## Open questions

- Local mode can't use the managed identity (D9). How does a developer reach a real tenant locally? TBD.
- `rest` plug: config-only (OpenAPI/endpoint list) or small code per service?
- Forms: Power Automate → SharePoint list per form acceptable?
