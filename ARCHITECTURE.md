# Enterprise Management Platform architecture proposal

**Status** — Proposed for Owner review, 18 November 2026. The functional baseline is version 1.0 of the [SRS](specifica_dashboard_gestionale.md). The [delivery plan](PLANS.md) assigns requirements and evidence to phases. This review uses published compatibility constraints. The workspace contains planning material and skill metadata, with no application manifest, dependency lockfile or Git history at discovery.

## Deployment and trust boundaries

Use a modular monolith for transactions across core business domains. Deploy the web frontend, API and workers independently from the same repository. Scale stateless request handlers horizontally and workers by queue lag. Size the database, object storage and media nodes against separate workloads. Introduce service extraction or a second search engine only against measured contention and a documented ownership boundary.

```mermaid
flowchart LR
    B[Browser] --> G[HTTPS gateway]
    G --> UI[Next.js dashboard and consoles]
    G --> API[NestJS core API and session handler]
    API --> ID[OIDC identity provider]
    API --> DB[(Core PostgreSQL)]
    DB --> W[Outbox relay and workers]
    W --> Q[(Job queue)]
    Q --> W
    API --> F[Private file storage]
    W --> F
    W --> SC[Quarantine scanner]
    API --> M[Media control API]
    M --> SFU[SFU]
    B -->|WebRTC direct or via TURN| SFU
    B --> V[Separate vault origin and client]
    V --> VA[Vault API]
    VA --> ID
    VA --> VD[(Dedicated ciphertext store)]
```

The gateway exposes the dashboard and same-origin core API over TLS. Media signaling and transport have dedicated ingress. Database, queue, internal administration and object storage use restricted network paths. The IdP hosts login and recovery. The vault has its own ingress, OIDC client, host-only cookie, API audience, release permissions, database, backups and service identity. The core can check entitlement and link to its origin. Core services have no read path into vault storage.

## Authority and lifecycle

| Boundary | Source of authority | Enforcement |
|---|---|---|
| Identity and session | Global account keyed by OIDC issuer and subject. IdP verifies credentials and factors. Core owns membership and invitation intent. | Authorization code flow with PKCE, state and nonce. Core validates issuer, audience and token lifetimes. Browser gets a rotating opaque Secure, HttpOnly, SameSite cookie. Require CSRF protection on mutations, idle and absolute expiry, server revocation and fresh MFA for sensitive operations. |
| Platform and holding | Explicit scoped role grants with issuer, expiry and delegation ceiling. Holdings group companies. | Separate Owner endpoints, step-up and short console sessions. Expose approved aggregates and service health. Prevent self-promotion and loss of the last Owner. Audit privileged actions, apply dual approval for destructive governance where staffing permits. |
| Workspace | Proposed tenant is one company or separately isolated project. Team, project and ordinary personal work are tenant-owned. A global account can hold several independent memberships. | Resolve the requested workspace per request, including different browser tabs. Verify current account, tenant and membership state, module, action and resource ownership or grant. Use the same decision in lists, counts, previews, links, writes, downloads and exports. Local suspension affects only this membership. |
| Database | Module-owned tables. Tenant primary or unique keys include workspace and resource ID. Child, parent, membership and ACL references enforce the same tenant with composite foreign keys or typed grant tables. | Use parameterized queries and transaction-local tenant context on one pooled connection. Tenant tables use RLS for reads and writes, with FORCE RLS and separate migration credentials. Application and worker roles lack ownership, superuser and BYPASSRLS. Missing context denies access. Keep global catalogs and authorized aggregate projections separately scoped. |
| Asynchronous and realtime | Events carry workspace, actor or constrained service purpose, resource ID, schema version and correlation ID. | Commit the domain write and outbox entry together. Relay with at-least-once delivery. Consumers deduplicate transactionally, recheck current authority at execution/delivery, use bounded retries and a dead-letter queue. Bind subscriptions to identity and scope. Drop revoked subscriptions and recheck on reconnect. |
| Derived data | PostgreSQL full-text and authorized projections initially. | Filter before ranking, counting or paginating. Include tenant, principal and policy revision in any private cache key, default to uncached private responses at CDN and SSR layers. Invalidate on revocation, recheck live grants for stale projections. Audit and notifications carry minimal references, with current authorization on display. |

Check the actual pool and every repository path under non-owner credentials during Foundation. RLS protects against missing tenant filters. Its normal bypass roles, table-wide operations and integrity checks require explicit database privileges and error handling. [PostgreSQL row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)

## Domain ownership and contracts

| Owner | Authoritative data and cross-module contract |
|---|---|
| Identity adapter, Workspace, Authorization | Profile, workspace lifecycle, member invitation, team, role grant, resource grant. IdP handles login, reset and MFA. Bind a one-use invitation to a verified identity and consume it atomically. Membership revocation emits an outbox event. |
| Projects, Tasks, Notes | Project membership, assignments, task status, page hierarchy, block JSON and revisions. Each module writes its own rows. Linked documents retain their ACL. Use conditional revision updates, sanitize blocks and URLs, reject parent cycles. |
| Files | Private object versions, folder and ACL, scan verdict, tenant quota reservation. Reserve bytes atomically, upload into quarantine, scan immutable object version, verify checksum, then publish. Release expired reservations. Receipts and attachments reference validated file IDs and enforce both parent and file access. |
| Calendar and Meetings | Calendar owns event time, timezone, all-day date and RSVP projection. Meetings owns invitation authority, room, session and host controls. Bind one calendar event per source ID. Publish schedule changes and cancellations idempotently. Only a fresh participant authorization can issue a room-scoped grant. |
| Finance | Expense revision, exact decimal amount and ISO currency, policy and approval history. Submit/approve atomically against revision, reject self-approval and duplicate action. Aggregate per currency until a conversion policy exists. |
| Overview, Notifications, Search and Analytics | Read projections with source IDs, freshness and definitions. Expose only authorized results. Deliver in-app notifications idempotently. Security Center reads the user's sessions and security events. |
| Administration, Owner and Audit | Scoped commands routed to owning modules. Write privileged outcomes, scope and trace ID to a restricted append-only sink with a separately protected retention copy. No SQL or shell console. |
| Personal Vault | One vault per eligible global identity across workspace changes. Separate engine owns opaque record IDs, encrypted revisions, authenticated envelopes, conflict handling and encrypted export. Personal secrets never enter core integrations. |

REST JSON under `/api/v1` uses versioned OpenAPI, validated cursor/limit/filter inputs, problem details, opaque IDs and consistent denial responses. Key repeatable commands by workspace, actor, operation and idempotency key with request fingerprint. For edits, require the expected version and return an explicit conflict. SSE suits initial one-way notifications. Add bidirectional collaboration with its own subscription checks in P1. Keep vault APIs restricted to the authenticated subject as in §12.3.

### Project collaboration contract

The approved PROJ-02 and TASK-01/04 policy makes each new project's creator the lead. Only the lead grants delegation. Leads and delegates manage project membership and assign explicitly shared tasks. Project metadata retains the existing workspace visibility boundary. Workload projections select the current assignee's shared tasks and the author's personal tasks. Shared task fields are editable by the current assignee. Permission changes require recent authentication, a scoped grant and an expected revision.

A task's immutable author, current assignee and each notepad's author are separate references. The membership foreign key clears assignments on removal. RLS rechecks current task visibility for history, notifications and notepads and checks notepad authorship independently. The assignment event is appended in the same transaction as the revision change and supplies the current recipient's in-app notification. Concurrent ordinary workspace requests take compatible advisory locks. Roster, sharing and assignment writes take the exclusive lock for that workspace and reevaluate permissions after acquisition.

## Dependency compatibility review

The following are candidate release families and documented intersections. Historical package manifests below establish specific peer ranges. Select supported, patched versions at adoption. No install, audit, compilation, browser run or infrastructure benchmark has occurred. Record exact pins, image digests, maintenance status, advisories, license terms including commercial extensions, operating cost and exit path in the dependency register before adoption.

| Interface | Documentary finding and proposed baseline | Evidence still required |
|---|---|---|
| Web and API runtime | Node 24 LTS at a supported patch ≥24.15 fits Next 16's ≥20.9 floor and Nest 12 runtime and schematics. Nest 12 schematics require TypeScript 6. Use ESM for API/worker, validate Next and tooling against the chosen compiler. [Next](https://nextjs.org/docs/app/getting-started/installation), [Nest](https://docs.nestjs.com/migration-guide), [Node lifecycle](https://nodejs.org/en/about/previous-releases) | Clean frozen pnpm install with strict peers, typecheck, build, exercise production containers and CLI in CI. No forced peer overrides. |
| React and design system | React and React DOM 19 on the same patch fit the Next 16 manifest. shadcn/ui documents Tailwind 4 and React 19 support. Component source and styles belong to the core UI package. [Next manifest](https://raw.githubusercontent.com/vercel/next.js/v16.0.0/packages/next/package.json), [shadcn/ui](https://ui.shadcn.com/docs/tailwind-v4) | Check transitive peers, SSR hydration and themes on the approved browser matrix. |
| Editor and calendar | Tiptap 3 documents Next integration using a client editor and deferred initial rendering. Align Tiptap extensions and ProseMirror packages. FullCalendar React 6.1.19 declares React 19 and core ~6.1.19. Use aligned standard plugins for day/week/month/list. Premium scheduling has separate terms. [Tiptap](https://tiptap.dev/docs/editor/getting-started/install/nextjs), [calendar peers](https://raw.githubusercontent.com/fullcalendar/fullcalendar-react/v6.1.19/package.json), [calendar licensing](https://fullcalendar.io/license) | Verify extension licenses, JSON/Markdown round trips, DST, hydration and keyboard access. Review Yjs schema/version and access revocation before P1. |
| Identity and DB | Proposed PostgreSQL 17 for core and separate Keycloak database. PostgreSQL 17 appears in the IdP support matrix. Use the official IdP container with its bundled JVM, separate DB users and OIDC clients per environment. [Keycloak configurations](https://www.keycloak.org/server/supported-configurations) | Pin IdP and driver, verify migration/upgrade, MFA step-up claims, logout, password blocklist and IdP outage behavior. |
| Queue and cache | BullMQ documents Redis ≥6.2. Use a supported Redis release with reviewed license terms. Queue storage needs noeviction and persistence. Keep evictable caches in a separate instance if introduced. [Redis compatibility](https://docs.bullmq.io/guide/redis-tm-compatibility/), [connection policy](https://docs.bullmq.io/guide/connections), [Redis licenses](https://redis.io/legal/licenses/) | Verify exact server/client pair, provider command support, redelivery and recovery after failover. No vault payloads. |
| Media | LiveKit SDK/server, WebRTC and TURN form a separate media plane. A self-hosted server can admit an unexpired grant after removal. Short lifetime alone cannot enforce immediate disconnect or prevent replay inside that window. [Deployment](https://docs.livekit.io/transport/self-hosting/deployment/), [grant lifecycle](https://docs.livekit.io/frontends/reference/tokens-grants/) | Qualify server and both SDK pins against browsers, restrictive networks, moderation and token reuse after suspension. If the approved revocation bound cannot be met, change admission/deployment or withhold Meetings. |
| Objects | S3-compatible private storage requires provider-specific validation of signatures, checksums, multipart uploads and versioning. A presigned GET remains usable within its validity window. Propose an authenticated streaming download gateway for immediate checks on every new request. [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) | Prove ACL changes, range/resume, quota races, quarantine promotion and backup verification on chosen provider. Define behavior for in-flight streams. |
| Operations and search | Docker images, IaC, PostgreSQL full-text and OTel Collector feeding metrics/logs and Prometheus/Grafana. Introduce OpenSearch only if FTS misses the agreed search SLO. Use environment-specific KMS/secret manager. | Verify collector/exporter protocol, redaction and licenses for hosted or redistributed components, key rotation, decryptable infrastructure backups and the production rollback path. |
| Vault | A consolidated password-manager engine with a reviewed client-side protocol is the candidate. An engine, edition and deployment license remain unselected. Generic crypto libraries alone cannot establish compatibility with §6. | Require independent review of actual engine, account binding, recovery, encrypted export, metadata exposure, sync conflicts, license and verified client distribution. Reject candidates that allow administrative decryption. |

## Repository layout after approval

```text
apps/web/                   dashboard, My Work, Admin and Owner routes
apps/api/src/modules/       module-owned controllers, services, policies, persistence
apps/worker/                outbox dispatch, job orchestration, scanning and cleanup
apps/vault-web/             isolated build if the selected engine needs a web client
services/vault-api/         only if required by the approved integration
packages/ui/                shared core UI, theme tokens, responsive components
packages/contracts/         versioned public core DTOs, OpenAPI and event schemas
packages/authorization/     server-only policy vocabulary and evaluation
packages/configuration/     validated runtime configuration, secret references
infrastructure/             shared IaC with separate dev/staging/prod state and access
docs/                       ADRs, dependency register, threat models and runbooks
tests/                      integration, contracts, E2E, isolation, load and recovery
```

Keep domain migrations and unit tests alongside the owning module. Expose narrow public contracts between modules and enforce import boundaries in CI. Vault builds have an explicit dependency allowlist and separate review and deployment rights. Start local Git versioning at Foundation, review the initial file list and commit only approved project material. Deployment promotion uses the same immutable artifacts with distinct configuration and rollback-compatible migrations.

## Decisions requiring approval

All entries are proposals. Record the actual decision, approver, date and conditions in PROGRESS. The Owner approves the architecture and funding. Product, Security, Operations and Privacy provide the indicated specialist review. A later decision blocks its affected stream or release only.

| SRS decision | Recommendation or information required | Decision point and consequence |
|---|---|---|
| DEC-01 | Start as an internal proprietary web application. Reopen tenant provisioning, licensing and support before commercial SaaS. | Owner, architecture approval. Defines P0 distribution model. |
| DEC-02 | Supply workspace/user counts, peak concurrency, data volumes and growth, file limits, meeting sizes and regions. Set revocation bounds by channel and a synthetic benchmark workload. | Owner + Operations, baseline before sizing and performance acceptance. Without figures, cost and SLOs remain estimates. |
| DEC-03 | Approve modular TypeScript core, separate workers/media/vault and managed PostgreSQL/private object storage in an approved region. Confirm managed vs on-prem, operators, network and budget. | Owner + Operations, topology at architecture approval, provider and pins before provisioning. |
| DEC-04 | One workspace per company, optional holding, separate workspace for a fully isolated project. Shared-schema RLS plus backend policy. | Owner + Security, architecture approval. A dedicated DB per tenant changes provisioning, cost and restore. |
| DEC-05 | Global identity through OIDC, scoped User/Admin/Owner for P0, no implicit private-content access. Confirm delegation matrix, bootstrap/succession and authority for exceptional company access. | Owner + Security, role model at architecture approval, permission matrix before Foundation acceptance. |
| DEC-06 | Limit initial personal vault to authorized individual work credentials. Define eligibility across memberships, final departure, export window and deletion owner. | Owner + Privacy, before vault integration and offboarding sign-off. |
| DEC-07 | Prefer an independently reviewed existing engine with isolated client origin. Confirm whether the web distribution threat model is acceptable and fund independent testing. | Owner + Security, boundary at architecture approval, product/license before vault work. If unsuitable, keep vault disabled pending revised decision. |
| DEC-08 | User-held recovery key, no administrative escrow, encrypted portable export. Approve supported devices, recovery ceremony, rollback limits and loss policy. | Owner + Security, before vault implementation. A lost master and recovery factor can mean permanent loss. |
| DEC-09 | Internal participants only in P0. Recording off. Approve media host, capacity, removal/reconnect guarantee and budget. P1 recording, external guests and E2EE require separate modes and policy. | Owner + Operations + Privacy, before media integration. Recording and E2EE need an explicit endpoint trust decision. |
| DEC-10 | One delegated approver per claim in P0, no self-approval, totals per currency. Set limits, receipt requirement, cost-center list and revision/reimbursement rules. | Finance owner, before Management. |
| DEC-11 | Approve jurisdictions, processors, data inventory, retention by class/category including backups, deletion holds and audit access. Review workplace analytics and meeting policies with qualified privacy owners. | Owner + Privacy, before provider commitment or affected production processing. |
| DEC-12 | Confirm full P0 scope, phase funding, named technical/security/release owners, capacity and independent vault review. Accept the reconciliation of priorities in PLANS. | Owner, scope and architecture approval before implementation. Estimate dates after staffing and workloads are known. |
