# Plugs

Setup notes per plug. Verify against current vendor docs when implementing.

## Writing a plug

A plug lives in `src/plugs/<name>/` and provides: a config schema for its connections, a way to get a credential, and handlers for the capability tools it supports (plus any plug-specific tools). Keep plugs independent of each other.

## microsoft-graph

For extra Microsoft 365 tenants.

- **App**: one multi-tenant app registration per connection, created in the hosting tenant (D9). Its only credential is a federated credential that trusts Patchbay's user-assigned managed identity, so there is no secret or certificate. An admin of the target tenant adds the app there (this creates its service principal). App-only. No Azure subscription needed in the target tenant.
- **Mail / calendar**: application permissions like `Mail.Read` cover *all* mailboxes by default. Scope them with [RBAC for Applications in Exchange Online](https://learn.microsoft.com/exchange/permissions-exo/application-rbac) and **remove the tenant-wide grant in Entra**, since both grants add up. Shared mailboxes must be in the scope. Don't use the legacy Application Access Policies.
- **SharePoint / OneDrive**: `Sites.Selected` with per-site grants. Avoid `Sites.Read.All` / `Files.Read.All`.
- **Forms**: no public Graph API for responses was found. Use a Power Automate flow that writes responses to a SharePoint list (or a group form's Excel sync) and read that.
- **Setup**: run `scripts/add-m365-connection.ps1` in the hosting tenant, then `scripts/connect-m365-tenant.ps1` as an admin of the target tenant (adds the app, shares sites, sets the Exchange scope), then add the connection to `patchbay.yaml` and run `deploy.ps1`. The Exchange scope matches primary SMTP addresses only, and new role assignments can take up to 2 hours to apply.
- **Limits**: `files_read` returns content for text files up to 2 MB only. Office and PDF files return metadata and a link.

## gmail (planned, after v1)

For extra Google accounts.

- Google Cloud project, OAuth client, one-time consent per account, refresh token in Key Vault.
- `gmail.readonly` by default. Drafts need `gmail.compose`, which technically allows sending; Patchbay exposes no send tool.
- In "Testing" status refresh tokens expire after 7 days. Publish to "In production" for unattended use.

## rest (after v1)

For services without a connector. Approach TBD (see design.md open questions).
