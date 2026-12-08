# Decisions

Short log. Agents add entries as **Proposed**; only the maintainer sets **Accepted**. Add an entry for anything hard to undo, security-related, or that adds write actions.

| # | Decision | Why | Status |
|---|----------|-----|--------|
| D1 | Remote MCP server on Azure Container Apps, with a local mode for dev | Scheduled tasks must work while the laptop is off | Accepted |
| D2 | Entra ID of the hosting tenant as OAuth server for Claude, pre-registered client, owner-only | No identity provider to build; Entra has no dynamic client registration | Accepted, verified in M1 |
| D3 | Microsoft: one single-tenant app per tenant, certificate, app-only, scoped (Exchange App RBAC, `Sites.Selected`) | Unattended access without tenant-wide reach | Superseded by D9 |
| D4 | Connections in one YAML file, credentials referenced not stored, deny by default | Add connections without code; safe against prompt injection | Accepted |
| D5 | TypeScript on Node.js, official MCP SDK | Mature SDKs for MCP, MSAL, Graph, Google, Key Vault. Python is a fine alternative | Accepted |
| D6 | No send/delete/share tools in v1 | Unattended runs; limit damage | Accepted |
| D7 | Patchbay is the OAuth server Claude sees: it serves its own metadata, forwards `/authorize` and `/token` to Entra with `resource` removed and client and scope pinned, and has a registration stub that always returns the one public client (PKCE, no secret) | Entra v2 rejects the RFC 8707 `resource` parameter and has no dynamic registration. Entra still signs the tokens, and app assignment plus the server-side owner check decide who gets in | Accepted, verified in M1 |
| D8 | Stay on MCP SDK v1 until a needed feature is v2-only | Works with Claude today; avoids a migration during the auth and plug work | Accepted |
| D9 | Microsoft: one multi-tenant app per connection, registered in the hosting tenant, with a federated credential that trusts Patchbay's user-assigned managed identity. The target tenant adds the app and scopes it (Exchange RBAC for Applications, `Sites.Selected`). The app requests no tenant-wide mail permission | No certificates or secrets to store or rotate. Separate apps keep each tenant's grants apart. Cross-tenant use is [supported by Entra](https://learn.microsoft.com/entra/workload-id/workload-identity-federation-config-app-trust-managed-identity) | Accepted |
| D10 | In the cloud, `patchbay.yaml` is passed to the container as a Container Apps secret (base64, `PATCHBAY_CONFIG_B64`) | The config holds no secrets after D9, but keeping it out of the image and the repo is simple | Accepted |
| D11 | v1 is the `microsoft-graph` plug (mail, shared mailboxes, calendar, SharePoint files and lists) with the PowerShell deploy scripts. `gmail` and `rest` come after v1 | It covers the main use case and is already running. `gmail` needs Key Vault and a Google Cloud OAuth app, a separate setup that shouldn't hold back a release | Proposed |
| D12 | No IaC (Bicep/Terraform) in v1: the re-runnable `deploy.ps1` is the supported deploy path | One readable script is easier for a single owner to run and fix. Revisit when a second environment or a contributor needs IaC | Proposed |
