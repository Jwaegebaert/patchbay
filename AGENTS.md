# Patchbay — Agent Guide

Patchbay is a small, self-hosted remote MCP server that plugs extra services into Claude when the official connector is **already in use** (a second Microsoft 365 tenant, a second Gmail account) or **does not exist** (e.g. a niche SaaS with a REST API).

Status: v1.0.0 (TypeScript, Node.js 22+): the `microsoft-graph` plug, deployed with `scripts/`. Read [docs/design.md](docs/design.md) before writing anything.

## Concepts

- **Plug**: code that knows how to talk to one kind of service (`microsoft-graph`, `gmail`, later `rest`, …). Lives in `src/plugs/<name>/`.
- **Connection**: one configured instance of a plug, with an alias (`club`, `personal-gmail`). Defined in config, not code.
- Every tool call names a `connection`. The server checks the connection's allowlist before calling anything.

## Rules

1. Keep it small. Prefer one clear file over an abstraction. No framework, layer or doc unless something needs it now.
2. Never commit secrets, tokens, certificates or real tenant/customer identifiers. Real config is gitignored.
3. Read-only by default. Write actions (drafts, posting) are opt-in per connection; send/delete/share need a decision in [docs/decisions.md](docs/decisions.md) first.
4. The server enforces the allowlist. Never rely on the client to respect connection boundaries.
5. Adding a connection must not need code. Adding a plug should touch only `src/plugs/<name>/`, its registration, and [docs/plugs.md](docs/plugs.md).
6. Decisions are proposed by agents and accepted by the maintainer. Mark unknowns `TBD` in design.md; don't invent them.
7. Public repo: English, no references to the maintainer's clients or tenants.

## Commands

- `npm install`: install dependencies
- `npm run dev`: local server with reload on `http://127.0.0.1:3000/mcp` (local mode: no auth, loopback only; `PORT`/`HOST` override)
- `npm run check`: typecheck, lint and tests; run before handing work back
- `npm test`: tests only (Vitest, files in `test/`)
- `npm run build` then `npm start`: compile to `dist/` and run it
- `npm run dev` with `AUTH_TENANT_ID`, `AUTH_CLIENT_ID`, `AUTH_OWNERS` (object IDs, comma-separated) and `PUBLIC_URL` set: run with auth on
- `./scripts/deploy.ps1 -ResourceGroup <rg> -Owner <upn>`: create or update the Entra app and Container Apps deployment (PowerShell 7, `az login` to the hosting tenant; add `-LocalDockerBuild` if ACR Tasks is unavailable). Also uploads the local `patchbay.yaml` as config
- `./scripts/add-m365-connection.ps1 -Alias <alias> -ResourceGroup <rg>` then `./scripts/connect-m365-tenant.ps1` (target-tenant admin): set up a `microsoft-graph` connection, see [docs/plugs.md](docs/plugs.md)
