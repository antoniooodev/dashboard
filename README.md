# Forma workspace dashboard

The first dashboard slice supports workspace switching, shared projects, personal tasks, due dates, task completion, search over visible projects and tasks, and activity totals. The overview reads PostgreSQL through the NestJS API. The Next.js interface supports Italian, two themes and mobile navigation.

## Run locally

Use Node 22.22.3+ on the 22.x line or Node 24.15+ on the 24.x line and pnpm 12.4.1. Run from the repository root as an ordinary user. The native development database requires a platform supported by the pinned embedded-postgres package, available loopback ports and permission to use OS shared memory.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open **http://127.0.0.1:3100**. The script starts PostgreSQL, the core API and Next.js. The API and database bind to loopback. The browser origin must match `PUBLIC_ORIGIN` for writes. The launcher derives it from `PORT` (default 3100). It also accepts `API_PORT` (4311) and `PGPORT` (55431). Stop the launcher with Ctrl+C.

Each new local browser session receives two private synthetic workspaces. Studio Atlas contains editable project/task fixtures. Laboratorio starts empty. A valid session cookie restores the same workspaces after reload or server restart. Signing out revokes that session. A new local sign-in provisions a fresh fixture identity. Fixture provisioning is specific to this development launcher. The ignored `.local/` directory contains the database and generated development credentials. Do not share it.

## Data and boundaries

Projects are visible to active members of their workspace. Only a task's owner can see or change that task. Project percentages use **the current user's completed tasks divided by their total tasks in the project**. The chart counts creation and current completion timestamps per database calendar day. Reopening a task removes it from completed totals. Agenda lists open personal tasks sorted by due date. Dates are stored as PostgreSQL dates. Workspace-local timezone configuration and historical audit events belong to a later delivery.

Each request resolves a server session and checks identity, workspace and membership. PostgreSQL enforces tenant and owner policies inside the same transaction under the restricted runtime role. Task writes check the expected version. Changing workspaces clears the previous view before loading data. The dashboard displays only implemented actions.

## Commands

| Command | Purpose |
|---|---|
| `pnpm lint` | Check source and test code with Oxlint. |
| `pnpm typecheck` | Check API and web TypeScript. |
| `pnpm build` | Compile NestJS and build optimized Next.js assets. |
| `pnpm test` | Create an isolated temporary PostgreSQL cluster on port 54318 and API on port 54319. Exercise authorization, cross-workspace references, peer isolation, conflicting updates and logout. |
| `pnpm test:browser` | With the development service running, use the matching Playwright Chromium installation to verify desktop and mobile workflows. `TEST_ORIGIN` can select another local instance. |

For a machine without the matching Chromium runtime, install it using `pnpm exec playwright install chromium`.

## Deployment boundary

The production API requires a pre-provisioned PostgreSQL DB, a restricted login role named `dashboard_runtime`, an HTTPS `PUBLIC_ORIGIN`, and an OIDC issuer and client. A migration owner applies `apps/api/migrations/001_dashboard.sql`. Provision known issuer/subject identities and approved memberships using a separate administration identity. Register the exact callback `PUBLIC_ORIGIN/api/v1/auth/callback`. Supply `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID` and the provider-required `OIDC_CLIENT_SECRET` through environment-specific secret management.

The API uses the authorization-code flow with PKCE, state and nonce. An authenticated subject must already be enabled in the core identity table. The API issues a host-only HttpOnly session cookie and uses Secure on HTTPS. Set `CORE_API_ORIGIN` for the Next.js rewrite at build time. The API listens on loopback for a same-host gateway. Use TLS and redact authorization callback queries, cookies and credentials in infrastructure logs.

Production qualification is pending. Foundation still needs a real IdP acceptance run, MFA/step-up, invitations, policy/permission management, audit, pagination, quotas and deployment hardening. The [progress register](PROGRESS.md) separates implementation from verified product gates.
