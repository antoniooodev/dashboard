# Enterprise Management Platform architecture proposal

**Status** — P0 architecture approved by the Owner on 19 November 2026. The functional baseline is version 1.0 of the [SRS](specifica_dashboard_gestionale.md). The [delivery plan](PLANS.md) assigns requirements and evidence to phases. This review uses published compatibility constraints. The workspace contains planning material and skill metadata, with no application manifest, dependency lockfile or Git history at discovery.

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

Project details include a workspace-unique uppercase code, description, status, civil planning dates and the current lead's name. Projects without a manual code receive one derived from their ID. The lead can edit these details with a revision independent of the team roster. Project status is descriptive. The task, file and calendar access policies continue to evaluate their own grants. [Project Details API v1](apps/api/contracts/project-details.v1.yaml)

The project overview reads visible tasks, project-shared notes, calendar events, project folders and readable attachments. It also follows visible task links through the owning module's read policy. Progress is the percentage of visible, non-cancelled tasks that are complete. Recent activity uses authorized source references and timestamps. The overview bounds each resource list and the activity feed after applying access checks. [Project Overview API v1](apps/api/contracts/project-overview.v1.yaml)

Project event creation uses the active roster by default. An authorized organizer may select a subset through the Calendar contract. The event and invitations commit together after revalidating the selection. The organizer is always included. Event detail, notifications and RSVP use each participant's invitation and current access. [Calendar Events API v1](apps/api/contracts/calendar-events.v1.yaml)

A task's immutable author, current assignee and each notepad's author are separate references. The membership foreign key clears assignments on removal. RLS rechecks current task visibility for history, notifications and notepads and checks notepad authorship independently. The assignment event is appended in the same transaction as the revision change and supplies the current recipient's in-app notification. Concurrent ordinary workspace requests take compatible advisory locks. Roster, sharing and assignment writes take the exclusive lock for that workspace and reevaluate permissions after acquisition.

Task descriptions, civil start dates, tags and ordered checklist items belong to the task revision. The detail fetch returns one versioned snapshot when the editor opens. A start date must be on or before the due date. A details write preserves omitted metadata and uses the current owner or assignee rule. Legacy create receipts replay with the original request fingerprint when the metadata has default values. [Task Details API v1](apps/api/contracts/task-details.v1.yaml)

Task comments are append-only with idempotent creation and current task visibility. Private notepads retain their separate access policy. New attachments require task edit access and start private to the uploader. An uploader who can still read the task can manage their file and explicitly share it with current task readers after fresh authentication. Shared downloads require the Tasks and Storage modules, current task access, an active uploader and a published file. Trashing clears the file grant. [Task Conversation API v1](apps/api/contracts/task-conversation.v1.yaml)

Under TASK-05 and CAL-04, Tasks owns references to Notes pages, Calendar events and Storage files. Composite foreign keys bind each reference to its workspace, and a unique task and target pair prevents duplicate links. Reads intersect task visibility with the owning module's current projection before pagination. Only a task's current editor can change a link, and a link grants no access to its resource. Creation uses the existing idempotency receipt. Each new link has its own ID, so a retried deletion cannot affect a subsequent link to the same resource. The task's project continues to use its existing project reference. [Task Links API v1](apps/api/contracts/task-links.v1.yaml)

The personal inbox merges Calendar notices with the latest assignment event and current deadline for tasks in the recipient's workload. Each projection enforces live access before paging. Calendar retains its per-event read revision. Tasks records one personal acknowledgement per assignment event or deadline ID. A deadline becomes visible on its civil due date in the recipient's saved timezone while the task is open and the profile preference is enabled. A changed due date or recipient rotates the deadline ID. The profile exposes the independent `task_deadline_notices` preference. [Notifications API v1](apps/api/contracts/notifications.v1.yaml)

The same inbox exposes account security through a separate identity-scoped read contract. Account notices and their acknowledgements are bound to the owner by row-level security and require an active personal session. The source is the Identity module's sign-in, sign-out and session revocation events. Acknowledgement does not depend on workspace membership. The Security Center resolves the exact selected event under that same identity. [Notifications API v1.2](apps/api/contracts/notifications.v1.yaml)

### Workspace calendar publishing

Calendar owns workspace-wide and project events. Publishing a workspace event requires an active workspace membership, the enabled Calendar module and an explicit publisher grant. The organizer needs that live grant to edit or cancel. Publishing invites the active workspace members in the same transaction. Members who join later can view the schedule. Calendar limits RSVP and participant notices to current access and the invitation snapshot. [Calendar Events API v1](apps/api/contracts/calendar-events.v1.yaml)

The Calendar administration contract changes publisher grants for explicitly delegated workspace targets. It verifies recent MFA and current Calendar access, excludes workspace Admin targets and uses the workspace authorization lock. The grant change and its revisioned audit event commit together. Revocation leaves published events visible and removes the former publisher's authority to publish, edit and cancel company events. [Calendar Publisher Administration API v1](apps/api/contracts/calendar-publisher-administration.v1.yaml)

The agenda filters authorized Calendar entries and the viewer's task deadlines by personal, project or company scope before grouping by day. The same selection applies in day, week, month and list views. A project scope can include all projects or a single project in the current workspace.

### Workspace search and dashboard indicators

Search reads the current workspace's authorized Projects, Tasks, Notes and Storage projections on each page. It matches literal case-insensitive text and pages the combined results by resource type and ID. It returns minimal result fields and directs downloads to the file owner's authenticated endpoint. Subsequent pages apply current access before returning any matches. [Workspace Search API v1](apps/api/contracts/workspace-search.v1.yaml)

The overview timestamps each refresh and counts projects and workload tasks from the same records it returns to the UI. Due-soon counts and drill-downs share a seven-day civil period in the viewer's saved timezone. The Storage indicator uses the same aggregate delegation as the usage endpoint. [Dashboard Metrics API v1](apps/api/contracts/dashboard-metrics.v1.yaml)

Member counts use the authorized directory projection. Pending invitations use the invitation delegation and the same recent MFA check as the invitation inventory. Expired, accepted, cancelled and issuer-revoked invitations are excluded. Indicator drill-downs use the existing administration panel and its workspace checks.

### Delegated workspace administration

Calendar and Notes enablement requires an active per-module delegation, recent MFA and the expected setting revision. The workspace authorization lock serializes configuration changes with resource operations. The update and append-only audit record commit with the enablement change. Re-enabling a module restores access to retained records under current permissions. [Workspace Module Administration API](apps/api/contracts/workspace-module-administration.v1.yaml)

Workspace timezone changes use a separate expiring delegation, recent MFA, the workspace authorization lock and an audited revision. The Calendar composer uses the workspace default for company event source times. Personal projection continues to use each viewer's profile timezone. [Workspace Timezone API](apps/api/contracts/workspace-timezone-administration.v1.yaml)

A workspace-local directory grant permits the administration panel to list membership IDs, display names and local membership state. The read projection checks the grant and its expiry on each request. Team filters use dedicated tenant-scoped projections of team names and membership edges. Counts use the current workspace's memberships, independent of list filters. [Member Directory API v1](apps/api/contracts/member-directory.v1.yaml)

The directory exposes the workspace-local User or Admin classification. The migration owner maintains explicit Admin records. Global roles and individual administrative delegations are independent of this classification. Administrative writes continue to require their existing delegated authority. Membership lifecycle commands protect Admin targets from workspace operators. [Member Directory API v1.4](apps/api/contracts/member-directory.v1.yaml)

Membership suspension and reactivation require directory access and a separate, target-specific lifecycle grant. The command protects existing workspace administrators and verifies a recent session with the configured OIDC multifactor ACR. It locks the workspace against concurrent authorization changes, checks the expected status revision and updates the membership with an append-only audit event in the same transaction. Subsequent requests use the new local membership state. Reactivation restores eligibility under the current grants and module policies. [Member Directory API v1.1](apps/api/contracts/member-directory.v1.yaml)

The workspace audit viewer reads committed membership changes through a distinct workspace grant. The guarded database projection verifies current membership, delegation expiry and recent MFA before filtering and paging. It returns the action, actor, member, revision and timestamp. The runtime role reads through the projection, while the audited lifecycle command appends the events. [Workspace Audit API v1](apps/api/contracts/workspace-audit.v1.yaml)

The configuration audit uses an independent expiring workspace reader grant and verifies recent MFA for every page. A guarded projection combines committed Calendar and Notes module changes, company calendar publisher changes, storage quota changes and workspace timezone changes. It exposes change values, display names, revisions and timestamps with source-bound pagination. [Workspace Settings Audit API](apps/api/contracts/workspace-settings-audit.v1.yaml)

Revocation records a terminal local membership state with its timestamp and audit revision. Server authority and database policies read the inactive membership on subsequent requests. The tombstone preserves resource references and audit history. Membership state changes apply to the selected workspace, and the account retains its other memberships and personal session. [Member Directory API v1.2](apps/api/contracts/member-directory.v1.yaml) · [Workspace Audit API v1.1](apps/api/contracts/workspace-audit.v1.yaml)

### Provider-hosted credentials

The Security Center can start Keycloak password changes and TOTP setup when the deployment enables these actions. Each request starts a short, single-use OIDC flow with PKCE, state, nonce and fresh provider authentication. Forma binds it to the initiating session and accepts a callback only for that session and account. A valid callback atomically rotates the session. The provider collects credentials, enforces its realm policy and records credential activity. Forma relies on the verified provider identity for the session. [Account Credential Actions API v1](apps/api/contracts/account-credentials.v1.yaml)

Workspace invitation issuance requires a separate delegation and recent MFA. The panel returns a link whose secret lives in the URL fragment and whose digest is stored by the service. Acceptance requests the email scope in a fresh OIDC flow. The callback matches the verified email to the invitation, checks the issuer's current authority and creates the ordinary membership in the same transaction that consumes the invitation. Password registration and verification belong to the identity provider. [Workspace Invitations API v1](apps/api/contracts/workspace-invitations.v1.yaml)

For first-time Keycloak onboarding, an authorized IdP operator provisions the provider identity without credentials and initiates email verification and password setup through the provider's required-action email. Forma's invitation remains the separate authorization to join a workspace. Its OIDC client uses the normal sign-in privileges throughout the flow. [Keycloak required-action email API](https://www.keycloak.org/docs-api/26.8.2/rest-api/#_put_adminrealmsrealmusersuser_idexecute_actions_email)

The optional password recovery entry starts the Keycloak recovery variant of the OIDC authorization request. Keycloak validates access to the recovery address and handles reset links and credentials. Forma binds the recovery state to its browser cookie and consumes the short-lived state at return. The recovery return only navigates to the sign-in screen. A new normal OIDC authentication issues the session. [Account Credential Actions API v1.1](apps/api/contracts/account-credentials.v1.yaml)

When back-channel logout is enabled, Forma stores a digest of the provider's session ID. The callback accepts a signed, short-lived Logout Token for the configured issuer and client, then ends sessions for the exact issuer, subject and provider session ID. A single database lock serializes issuance with revocation for that provider session. Its termination marker blocks a late callback. Ending an active Forma session appends a personal security event in the same transaction. [OIDC Back-Channel Logout](https://openid.net/specs/openid-connect-backchannel-1_0.html)

Browser logout first deletes the current Forma session and pending sign-in and records the account event. When enabled it builds the trusted Keycloak end-session URL with a fixed application return address and the client identifier. Keycloak confirms and ends the browser SSO session. The flow uses the provider's existing browser cookies. [OIDC RP-Initiated Logout](https://openid.net/specs/openid-connect-rpinitiated-1_0.html)

Bulk remote revocation requires a current Forma session authenticated in the last ten minutes. A bound OIDC step-up rotates that session after verifying the same account. Single and bulk remote revocations serialize per account, and the bulk command preserves its initiating session. When it ends other active Forma sessions, it commits one account event with the deletion. Repeating the bulk command after success returns zero unless additional sessions have become active. [Account Credential Actions API v1.4](apps/api/contracts/account-credentials.v1.yaml)

Optional authentication issuance limits take one verified client address from the trusted loopback ingress. The API stores per-flow HMAC keys in a shared PostgreSQL counter with an expiring one-minute window. The counter serializes concurrent requests and prunes expired entries in bounded batches. Keycloak governs credentials and provider-side throttling.

When invitation email is enabled, issuance queues delivery in the invitation row in the same transaction. The API and worker derive the URL secret with HMAC from a separate environment key, the workspace ID and an invitation nonce. The database keeps the digest and clears the nonce when delivery ends. A separate PostgreSQL login reads due mail only for delegated workspaces. The worker claims one row per transaction and revalidates the invitation, issuer and workspace before SMTP submission. The workspace authorization lock and row locks serialize local revocation and delivery. Retries are bounded. SMTP acknowledgement can precede the database commit, so repeated attempts use the same Message-ID and single-use URL.

Personal profile revisions include a bounded avatar palette and an Italian or English preference. The preference controls the profile copy and dashboard header date format. The existing scope and revision continue to apply to all personal settings. [Profile API v1](apps/api/contracts/profile.v1.yaml)

Personal notification preferences filter Calendar and assignment notices before counting, paging and acknowledgement. Permission checks on Calendar and Tasks remain independent. Re-enabling a source exposes only its currently authorized entries and retains existing acknowledgements. [Notifications API v1.3](apps/api/contracts/notifications.v1.yaml)

### Notes and attachment authorization

The Notes read projection grants current content through owner, named, workspace, team or project scope. The page owner alone can edit or inspect revisions. Workspace team managers have a separate roster capability. Project or team audiences resolve membership on each read. Grant updates and downloads participate in the workspace authorization lock. Each attachment needs its own explicit grant to the page audience. Trashing the file clears that grant.

An upload commits a quota reservation with the filename, byte count and SHA-256 digest before it sends bytes to ClamAV. Only a successful scan can publish the object under its workspace, page and file ID. Failed scans and interrupted uploads remain unavailable for download. The authenticated gateway verifies the stored digest before returning a download. Quota includes pending uploads and trash. A separate storage-management delegation controls aggregate usage. A permanent deletion persists its intent and prevents recovery before invoking the object store. A retry can complete cleanup after a partial failure.

### Personal expense drafts

Finance is enabled per workspace. Draft rows use composite workspace and owner membership references. Authorization checks the current workspace and module, and row-level security limits draft reads, edits and totals to the owner. Create receipts bind retries to the original payload, and revisions reject stale edits. PostgreSQL numeric values and decimal strings preserve exact amounts in the API and in totals grouped by currency. [Expenses API](apps/api/contracts/expenses.v1.yaml)

### Workspace file library

Standalone folders have a workspace owner, an audience (personal, project roster or workspace) and a read or edit permission. Each attachment has one parent in Notes, Tasks or the storage library. These contracts apply their own access policies. All byte reservations, including pending uploads and trash, share one tenant quota. Folder objects have independent physical IDs, so an atomic metadata update can publish newly scanned content at a stable file URL and keep the old object recoverable. A revision conflict preserves the published bytes. Daily usage deltas commit with the metadata transactions.

The delegated Storage usage endpoint groups charged bytes by owner module and by published, reserved or trashed state. Its response contains aggregate byte totals and historical daily changes. File listings and downloads continue through their own resource grants. [Storage API v1.1](apps/api/contracts/storage.v1.yaml)

Quota changes use a separate workspace delegation with a maximum byte ceiling and MFA. Storage locks the workspace and serializes with upload reservations before checking the current charged total. The revisioned quota update and audit event commit together.

The bounded retention worker uses its own database login and workspace delegation. The reservation commits before external deletion. A second transaction locks the current policy, module, workspace, delegation and file while deleting the S3 object. Success removes the metadata and records an audit entry. A retry resumes a previous intent. A new deletion hold prevents further attempts.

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

## Approved directions and outstanding inputs

The Owner accepted the recommended directions on 19 November 2026. The approval record and conditions are in PROGRESS. Input requests in this table remain open until the values and evidence are supplied. The Owner approves the architecture and funding. Product, Security, Operations and Privacy provide the indicated specialist review. A later decision blocks its affected stream or release only.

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
