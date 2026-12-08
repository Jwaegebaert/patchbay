# Patchbay
n[![CI](https://github.com/Jwaegebaert/patchbay/actions/workflows/ci.yml/badge.svg)](https://github.com/Jwaegebaert/patchbay/actions/workflows/ci.yml)

A small, self-hosted [MCP](https://modelcontextprotocol.io) server that connects Claude to Microsoft 365 tenants its built-in connector can't reach: a second tenant, a club or side business, a shared mailbox elsewhere.

Claude's Microsoft 365 connector covers one tenant. Patchbay adds one more connector that can hold many **connections**, each with an alias and a strict list of what it may read:

```
mail_search(connection: "club", mailbox: "info@club.example", query: "invoice")
files_search(connection: "club", site: "https://club.sharepoint.com/sites/Board", query: "minutes")
```

## Features

- **Read-only tools**: `mail_search`, `mail_read`, `mail_thread`, `calendar_list`, `files_search`, `files_list`, `files_read`, `list_items` and `connections_list`.
- **Allowlist per connection**: tools, mailboxes and SharePoint sites. The server enforces it, so an email with a prompt injection can't widen it.
- **No stored secrets**: Microsoft connections sign in with Patchbay's managed identity through a federated credential.
- **Owner-only**: sign-in through Entra ID, plus a check on your user ID. Every tool call writes an audit line.
- **Cheap to run**: Azure Container Apps that scales to zero. Expect a few euros a month, mostly the container registry.

## Setup

You need an Azure subscription, the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli), [PowerShell 7.4+](https://learn.microsoft.com/powershell/scripting/install/installing-powershell) and a Claude plan that supports custom connectors. Each script is safe to run again.

**1. Deploy** to the tenant that will host Patchbay. The owner is the account you'll sign in with from Claude.

```powershell
az login --tenant <hosting-tenant>
./scripts/deploy.ps1 -ResourceGroup rg-patchbay -Owner you@yourtenant.example
```

This creates the Entra app, a managed identity, a container registry and the Container App, and prints the connector URL.

**2. Add a connection** for each Microsoft 365 tenant you want to reach.

```powershell
./scripts/add-m365-connection.ps1 -Alias club -ResourceGroup rg-patchbay
```

It prints a command for an admin of that tenant (`connect-m365-tenant.ps1`). That command adds the app to their tenant and limits it to the mailboxes and sites they name. See [docs/plugs.md](docs/plugs.md) for what it grants.

**3. Configure.** Copy `patchbay.example.yaml` to `patchbay.yaml`, paste the block the script printed, and run `deploy.ps1` again to upload it.

```yaml
connections:
  club:
    plug: microsoft-graph
    tenantId: "club.onmicrosoft.com"
    clientId: "<appId printed by add-m365-connection.ps1>"
    mailboxes: ["info@club.example"]
    sites: ["https://club.sharepoint.com/sites/Board"]
    tools: [mail_search, mail_read, mail_thread, calendar_list, files_search, files_list, files_read, list_items]
```

Anything not listed is denied, and an invalid file stops the server from starting.

**4. Connect Claude.** In Claude, go to Settings → Connectors → Add custom connector, paste the URL and sign in as the owner. Then ask Claude to "list my Patchbay connections".

## Development

```powershell
npm install
npm run dev     # http://127.0.0.1:3000/mcp, no auth, loopback only
npm run check   # typecheck, lint, tests
```

Local mode runs the server and its policy checks. Calls to Microsoft need the managed identity, so they only work in Azure.

## Status

| Plug | For | Status |
|------|-----|--------|
| `microsoft-graph` | Extra Microsoft 365 tenants: mail, shared mailboxes, calendar, SharePoint | v1 |
| `gmail` | Extra Google accounts | Planned |
| `rest` | Services without a connector, described in config | Later |

[Design](docs/design.md) covers how it works and the roadmap, and [decisions](docs/decisions.md) logs the choices behind it. Contributions are welcome. Agents and humans alike should start with [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
