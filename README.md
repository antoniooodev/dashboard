# Forma workspace dashboard

Forma is the approved interface name. The SRS uses Enterprise Management Platform as its working title.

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

Projects are visible to active members of their workspace. Tasks start private to their author. Explicitly shared tasks are visible to their current assignee and the project's managers. Project percentages use **completed tasks in the current user’s workload divided by all tasks in that workload for the project**. The chart groups creation and current completion timestamps by calendar day in the user’s saved IANA timezone (UTC initially). The personal profile supports versioned changes to display name and timezone. Reopening a task removes it from completed totals. Agenda groups open personal tasks by due date in day, Monday-first week, month and monthly agenda-list views. Changing view preserves the selected date. The period arrows advance one day, week or month according to the view. Select a day to inspect its deadlines or create a task due that day. Arrow keys move the selection by one day or one week. The Today action uses the profile timezone. Dates are stored as PostgreSQL dates. Workspace-local timezone configuration and historical audit events belong to a later delivery.

Each request resolves a server session and checks identity, workspace and membership. PostgreSQL enforces tenant and owner policies inside the same transaction under the restricted runtime role. Task writes check the expected version. Changing workspaces clears the previous view before loading data. The server enforces the workspace module allowlist and the member's project-creation grant. Projects must be enabled for their dependent tasks. Disabled modules retain their rows and are excluded from overview data, searches and mutations. A migration owner configures `workspace_modules` and `memberships.may_create_projects`. New non-fixture memberships default to lacking this grant. Project and task creation accept a UUID `Idempotency-Key` scoped to user, workspace and operation. Replaying an accepted payload returns the same resource. A conflicting payload returns 409.

The personal Security Center lists active application sessions and the latest 20 account events. Users can revoke another session and log out of their current session. Session lifetime is eight hours with a 30-minute inactivity limit and minute-granularity activity recording. A global account suspension invalidates prior sessions even after reactivation. Suspending a membership affects only that workspace. The browser label is a coarse user-agent classification. No raw user agent is stored.

The Tasks page provides list, table and Kanban views for the active workspace or selected project. Priority filters apply to all three. Task owners can drag cards or use the status selector on desktop, keyboard and touch devices. The six initial workflow states follow SRS §5.4. Completed and cancelled tasks leave the open workload and calendar. Cancelled tasks remain in the project's total and are visible on the board and in the full list or table. Reopening a task makes its deadline active again.

The v1 workspace endpoint `PATCH tasks/{id}` accepts `{status, version}` or the legacy `{done, version}`. Both share the task detail revision and return 409 for a stale update on a visible task. Existing completion timestamps determine completed status. Previously open tasks and new tasks default to `todo`. The legacy open command preserves an active stage or reopens a terminal task as `todo`.

Expand **Cronologia degli stati** in the task editor to see the recorded transitions in the profile timezone. PostgreSQL appends each transition in the same transaction as the state change, including changes from legacy completion commands. Collection starts with migration 011. The v1 workspace route `GET tasks/{id}/history` returns the latest 20 entries in descending task revision order. Pass the returned `nextBefore` value as `?before=` for an older page. History reads require current access to the task.

Personal task details can be edited from a task list or search results. Title, project, due date and priority are validated together and saved only when the expected version still matches.

Each user with access to a task has a separate private plain-text notepad for it. The task list, workspace search and selected calendar day's list open the same editor. The v1 workspace routes `GET tasks/{id}/notes` and `PUT tasks/{id}/notes` require access to the task and address only the current author’s notepad. The read returns `{text, version}`. The write accepts that shape and returns the new version. Empty text clears the note and the editor accepts up to 10,000 UTF-16 code units. Notes have a separate revision from task details. A conflicting write returns 409, keeps the draft open and lets the user explicitly reload the stored version. Overview and search responses omit note contents.

## Project collaboration

The creator of a new project is its lead. The **Team** button appears in **Progetti** and in each project header. Members without management access see the applicable role requirement. From the Team panel, the lead adds active workspace members and grants or revokes project-specific management delegation. Delegates can add and remove ordinary members and assign shared tasks. The lead retains control over other delegates and the lead seat. New Studio Atlas fixtures include a synthetic colleague for the roster workflow.

A project member can explicitly share their own task in its editor. The initial assignee is its author. Managers can then reassign it from the Team panel. Removing an assignee from the roster clears the assignment and advances the task revision in the same transaction. The task stays available to managers for reassignment. Rejoining the project does not restore the old assignment. Personal lists, project progress, charts, deadline views and search use the current user's workload. The overview shows the latest 20 current assignments made by another person and refreshes when the browser window regains focus.

Status and assignment events share the task revision cursor. The task editor shows who received a shared task. The roster records the actor, previous role, new role and time. A notepad belongs to its original author and can be opened while that author has task access. Reassignment never copies a notepad to another member.

| Workspace v1 route | Contract |
|---|---|
| `GET projects/{id}/team` | Lead or delegate reads the eligible workspace directory, roster, shared tasks and recent role changes. |
| `PUT projects/{id}/members/{user}` | Send `{role,version}` using the roster version. Roles are `member`, `delegate` and `removed`. |
| `PUT tasks/{id}/share` | The author sends `{version}` to share a personal task in a project where they are a member. |
| `PUT projects/{id}/assignments/{task}` | A manager sends `{assignee_id,version}` for a shared task and an active project member. |

These writes require authentication within the preceding ten minutes. HTTP 428 offers a new login using OIDC with a fresh authentication challenge. Only loopback development mode can rotate the current synthetic fixture session via local confirmation. Other workspace requests share a transaction-scoped PostgreSQL lock. Permission changes take that lock exclusively before evaluating grants or recording events. A stale roster or task revision returns 409.

Migration 012 requires a trusted migration connection able to read every legacy task, including disabled workspaces and modules. It fails on filtered RLS reads. The transaction preserves legacy note authors, contents and revisions. It recovers project leads from creation receipts. For a legacy project without a receipt, a provisioner must verify its lead independently and set its initially empty `projects.lead_id` to a member of the same workspace. The database adds that lead to the roster. Personal tasks in that project continue to work before provisioning. The embedded development database also restores recognizable Studio Atlas seed projects when the original workspace, project and synthetic identity share a creation transaction and there is one eligible fixture owner.

## Personal task filters

The list, table and Kanban views combine project, exact workflow status and priority against the current user's authorized workload. Choosing a project also opens its dashboard context. Selecting an exact status selects the compatible list tab. Choosing a broad status tab clears the exact status filter.

## Workspace note pages

**Note → Nuova pagina** opens a private page in the selected workspace. The editor saves after a short pause. Each successful change creates a revision, and a conflicting edit preserves the local draft. Recovering an older title, text and tags creates a new revision. Favorites are personal organization settings. New subpages belong to the same owner and workspace as their parent. Archiving or duplicating a page affects that page individually. The Markdown export reads the current saved version from the API.

**Usa editor a blocchi** converts the current text into an editable ProseMirror document. Apply a format to the current paragraph or selection. The editor supports headings, bullet and numbered lists, checklist items, quotations, code, HTTP(S) links and rectangular tables. **Aggiungi paragrafo** appends a paragraph, including after a table. Migration 021 stores the document with each revision. The API derives searchable text and Markdown from the validated document. Earlier text pages and revisions remain readable.

Use the list to filter by title, tag, favorite or archive state and sort by title or last modification. Workspace search also matches active pages by body text. Task notepads remain a separate resource. Migrations 019–020 add the page, revision and organization data. The local launcher enables Notes for synthetic workspaces. Provisioned environments require explicit activation of the `notes` module. See the [versioned Notes API contract](apps/api/contracts/notes.v1.yaml).

**Condividi pagina** grants read access to selected people, a current workspace team, a project roster or the workspace. Reading, searching and exporting check the live grant. Revision history, writing and subpages stay owner-scoped. Delegated team managers can manage the workspace roster in **Profilo personale → Team**. A project assignment and workspace team membership are distinct.

**Allegati della pagina** accepts UTF-8 text and PNG images up to 2 MiB. The service reserves tenant quota, scans with ClamAV and writes to private S3 storage. A failed scan leaves a pending reservation that the owner can retry or remove. Page owners can explicitly share each clean file with page readers. Moving a file to the trash revokes its sharing and retains its quota reservation. A restored file is private. Permanent removal checks recent authentication, the workspace retention period and any deletion hold.

Enable both the Notes and Storage modules, supply a workspace storage policy and inject `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `CLAMAV_HOST` and `CLAMAV_PORT` into the API environment. For local development the launcher also reads those six values from the ignored file `.local/attachment-api.env` and passes them to the API process. Environment variables take precedence. The application needs object-level read, write and delete access to its bucket. Development fixtures use a 100 MiB quota and 30-day retention. Provisioned workspaces require explicit limits. The CI workflow starts digest-pinned services and runs upload, scan rejection, access, purge and recovery checks. The recovery fixture uses disposable buckets on a loopback endpoint and requires test credentials that can create and remove those buckets.

## Workspace file library

**File → Nuova cartella** creates a personal, project or workspace folder. The owner sets the whole folder to read-only or editable for its audience. Project folders follow the current project roster. Folder access changes require a recent login and take effect on the next listing, download, search or write. Replacing a file in an editable folder checks its revision, scans the replacement and keeps the previous bytes in the trash. The file retains its download URL. The library shares the tenant quota with Notes attachments and can be enabled independently of Notes. Workspace search supports filename and folder name. Storage delegates can inspect current usage and daily changes over the last 30 UTC days. See the [Storage v1 contract](apps/api/contracts/storage.v1.yaml).

**Retention processing.** Run `node scripts/storage-retention.mjs WORKSPACE_UUID BATCH_SIZE` from a scheduler with a dedicated `STORAGE_WORKER_DATABASE_URL`. Supply the same S3 endpoint and bucket with separate credentials limited to object deletion under the delegated workspace prefix. Grant that database login execute access to `reserve_retained_file(uuid)`, `lock_retained_object(uuid,uuid)` and `finish_retained_object(uuid,uuid)` and register it in `storage_retention_delegations` for the intended workspace. The default batch is 50 entries. Set the workspace retention period before scheduling. An optional workspace policy, `pending_retention_hours`, allows the worker to reclaim abandoned upload reservations after the configured interval. Its default is unset. The worker rechecks the login delegation, workspace state, Storage module and deletion hold. Failed object deletion leaves a retryable intent. Completed removals are recorded in `storage_retention_events`. Provider version retention, backups and legal holds also require deployment-specific configuration.

## Project calendar

In **Agenda → Nuovo evento**, a project lead or delegate creates an all-day event or a timed interval and invites the current active project team, including the organizer. The four calendar views place events alongside personal task deadlines. Each invitation has a private participation response. **Panoramica → Inviti da confermare** opens the selected date for any of the next 20 pending invitations, ordered by date. Removing a project member deletes their invitations. Adding someone later only affects future invitation lists.

Select an event in Agenda to open its description. An invited project lead or current delegate can edit the title, description and schedule, or confirm cancellation. A change to the date, interval or source timezone requires fresh RSVP from every invitee. Title and description changes preserve attendance. Cancelled entries stay visible to invitees and stop accepting responses. The overview lists the latest unread change per event by another manager, up to 20 events. Acknowledgements belong to one recipient and event revision.

**Panoramica → Eventi nei prossimi 15 minuti** shows upcoming confirmed project events in the profile timezone. Select a reminder to open the event in Agenda. The visible overview refreshes reminders every 30 seconds. A schedule change requires a new confirmation.

Use the calendar notification bell to review invitations, changes and cancellations issued by other participants. The history uses the current event title and profile-local day. Marking a notice as read acknowledges that event through the selected revision. The profile setting for confirmed-event reminders also applies to direct reminder queries. Existing profile clients may omit `event_reminders` on update to preserve the stored value.

Migration 018 records each new event revision transactionally. For pre-existing events it imports the invitation and the last retained change. Older creation times are unknown. Revoking the invitation removes the event from the reader’s history. See the [v1 notification contract](apps/api/contracts/calendar-notifications.v1.yaml).

Migration 014 introduces the `calendar` workspace module for project events. Both Projects and Calendar must be enabled. Task deadlines still require Tasks. The embedded development launcher enables Calendar in existing synthetic workspaces at upgrade and in new fixtures. Other environments require explicit workspace activation.

| Workspace route under `/api/v1/workspaces/{workspace}` | Contract |
|---|---|
| `POST calendar/events` | Accepts `project_id`, `title` and either an ISO civil date in `event_day` or the timed schedule described below. The event and invitations commit together. An optional `description` accepts up to 2,000 characters. A UUID `Idempotency-Key` deduplicates creation. |
| `GET calendar/events?from=YYYY-MM-DD&to=YYYY-MM-DD` | Returns the caller's invitations and RSVP versions overlapping an inclusive interval of up to 42 profile-local dates. |
| `GET calendar/reminders` | Lists the current user's confirmed timed events starting within the next 15 minutes, ordered by UTC start and event ID. The request checks access and session expiry without extending the idle timeout. |
| `GET calendar/events/{id}` | Reads the current invitee’s event details, `event_version` and personal RSVP `version`. |
| `PUT calendar/events/{id}` | An invited manager submits `version` (the expected event revision) with either `title`, `description` and the schedule, or `cancelled: true`. A stale conflicting change returns 409. Matching retries preserve the revision. |
| `PUT calendar/events/{id}/read` | Acknowledges the current `version` of an event update for the signed-in invitee. A newer revision requires another acknowledgement. |
| `PUT calendar/events/{id}/rsvp` | Accepts `response` (`accepted`, `tentative` or `declined`) and the invitation's expected `version`. A repeated response returns the stored revision. A conflicting change returns 409. |

For a timed schedule, send `kind: "timed"`, `starts_at` and `ends_at` as whole-second UTC timestamps ending in `Z`, and an IANA `time_zone` such as `Europe/Rome`. The calendar form accepts source-local times, rejects skipped clock times and asks for the UTC offset when a clock time occurs twice. The editor reopens in the source zone. Each viewer sees the interval in their saved profile timezone. Every local day touched by the interval includes the event. The end is exclusive. Migration 016 retains date-only events and existing RSVP revisions. To convert a timed event to all-day, send `kind: "all_day"` explicitly with `event_day`.

## Commands

| Command | Purpose |
|---|---|
| `pnpm lint` | Check source and test code with Oxlint. |
| `pnpm typecheck` | Check API and web TypeScript. |
| `pnpm build` | Compile NestJS and build optimized Next.js assets. |
| `pnpm test` | Create an isolated temporary PostgreSQL cluster on port 54318 and API on port 54319. Exercise authorization, cross-workspace references, peer isolation, conflicting updates and logout. |
| `pnpm test:restore` | Rehearse a cold physical core database restore between disposable clusters on ports 54511–54512 with a restricted API on 54513. Checks revisions, tenant boundaries, suspended membership and session invalidation after restore. |
| `pnpm test:browser` | With the development service running, use the matching Playwright Chromium installation to verify desktop and mobile workflows, keyboard focus and automated WCAG checks on the light overview, task dialog, dark overview and mobile agenda. `TEST_ORIGIN` can select another local instance. |

For a machine without the matching Chromium runtime, install it using `pnpm exec playwright install chromium`.

## Real identity provider test

Run `pnpm test:oidc` with `KEYCLOAK_HOME` pointing to a clean, unpacked Keycloak 26.8.2 distribution and `JAVA_HOME` pointing to a Java 21 JDK. The harness copies the distribution to a temporary directory, generates TLS and account credentials, starts an isolated Keycloak realm and PostgreSQL, and exercises the production OIDC path with password and enrolled TOTP, including rejection of an invalid second factor. The test-only OTPAuth dependency supplies disposable authenticator codes. Ports 54443–54446 must be available. Node and the test client explicitly trust the temporary certificate. No changes to the workstation trust store are required. Application logout ends the core session. Upstream SSO logout and IdP back-channel revocation are separate outstanding integration work.

## Deployment boundary

The production API requires a pre-provisioned PostgreSQL DB, a restricted login role named `dashboard_runtime`, an HTTPS `PUBLIC_ORIGIN`, and an OIDC issuer and client. A migration owner applies the numbered SQL files in `apps/api/migrations/` in order, once per database, transactionally. The local launcher automatically upgrades the initial schema and records applied files. Provision known issuer/subject identities and approved memberships using a separate administration identity. Register the exact callback `PUBLIC_ORIGIN/api/v1/auth/callback`. Supply `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID` and the provider-required `OIDC_CLIENT_SECRET` through environment-specific secret management.

The API uses the authorization-code flow with PKCE, state and nonce. An authenticated subject must already be enabled in the core identity table. The API issues a host-only HttpOnly session cookie and uses Secure on HTTPS. Set `CORE_API_ORIGIN` for the Next.js rewrite at build time. The API listens on loopback for a same-host gateway. Use TLS and redact authorization callback queries, cookies and credentials in infrastructure logs.

Production qualification is pending. Foundation still needs privileged-role MFA and step-up enforcement, invitations, provider account recovery, administrative policy controls, audit retention, pagination, quotas and deployment hardening. The [progress register](PROGRESS.md) separates implementation from verified product gates.
