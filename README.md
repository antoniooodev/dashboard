# Forma workspace dashboard

Forma is the approved interface name. The SRS uses Enterprise Management Platform as its working title.

The first dashboard slice supports workspace switching, shared projects, personal tasks, due dates, task completion, search over visible projects and tasks, and activity totals. The overview reads PostgreSQL through the NestJS API. The Next.js interface supports Italian, two themes and mobile navigation. Its tokens, components and interface rules are documented in [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).

## Run locally

Use Node 22.22.3+ on the 22.x line or Node 24.15+ on the 24.x line and pnpm 12.4.1. Run from the repository root as an ordinary user. The native development database requires a platform supported by the pinned embedded-postgres package, available loopback ports and permission to use OS shared memory.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open **http://127.0.0.1:3100**. The script starts PostgreSQL, the core API and Next.js. The API and database bind to loopback. The browser origin must match `PUBLIC_ORIGIN` for writes. The launcher derives it from `PORT` (default 3100). It also accepts `API_PORT` (4311) and `PGPORT` (55431). Stop the launcher with Ctrl+C.

Each new local browser session receives two private synthetic workspaces. Studio Atlas contains editable project/task fixtures. Laboratorio starts empty. A valid session cookie restores the same workspaces after reload or server restart. Signing out revokes that session. A new local sign-in provisions a fresh fixture identity. Fixture provisioning is specific to this development launcher. The ignored `.local/` directory contains the database and generated development credentials. Do not share it.

## Data and boundaries

Projects are visible to active members of their workspace. Tasks start private to their author. Explicitly shared tasks are visible to their current assignee and the project's managers. Project percentages use **completed tasks in the current user’s workload divided by all tasks in that workload for the project**. The chart groups creation and current completion timestamps by calendar day in the user’s saved IANA timezone (UTC initially). The personal profile supports versioned changes to display name and timezone. Reopening a task removes it from completed totals. Agenda groups open personal tasks by due date in day, Monday-first week, month and monthly agenda-list views. Changing view preserves the selected date. The period arrows advance one day, week or month according to the view. Select a day to inspect its deadlines or create a task due that day. Arrow keys move the selection by one day or one week. The Today action uses the profile timezone. Dates are stored as PostgreSQL dates.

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

In **Agenda → Nuovo evento**, a project lead or delegate creates an all-day event or a timed interval. By default the event invites the active project team. **Scegli i partecipanti** lets the organizer invite a subset of the active roster. The organizer is always invited. The four calendar views place events alongside personal task deadlines. Each invitation has a private participation response. **Panoramica → Inviti da confermare** opens the selected date for any of the next 20 pending invitations, ordered by date. Removing a project member deletes their invitations. Adding someone later only affects future invitation lists.

Select an event in Agenda to open its description. An invited project lead or current delegate can edit the title, description and schedule, or confirm cancellation. A change to the date, interval or source timezone requires fresh RSVP from every invitee. Title and description changes preserve attendance. Cancelled entries stay visible to invitees and stop accepting responses. The overview lists the latest unread change per event by another manager, up to 20 events. Acknowledgements belong to one recipient and event revision.

**Panoramica → Eventi nei prossimi 15 minuti** shows upcoming confirmed project events in the profile timezone. Select a reminder to open the event in Agenda. The visible overview refreshes reminders every 30 seconds. A schedule change requires a new confirmation.

Use the calendar notification bell to review invitations, changes and cancellations issued by other participants. The history uses the current event title and profile-local day. Marking a notice as read acknowledges that event through the selected revision. The profile setting for confirmed-event reminders also applies to direct reminder queries. Existing profile clients may omit `event_reminders` on update to preserve the stored value.

Migration 018 records each new event revision transactionally. For pre-existing events it imports the invitation and the last retained change. Older creation times are unknown. Revoking the invitation removes the event from the reader’s history. See the [v1 notification contract](apps/api/contracts/calendar-notifications.v1.yaml).

Migration 014 introduces the `calendar` workspace module for project events. Both Projects and Calendar must be enabled. Task deadlines still require Tasks. The embedded development launcher enables Calendar in existing synthetic workspaces at upgrade and in new fixtures. Other environments require explicit workspace activation.

Under **Amministrazione workspace → Pubblicazione eventi**, authorized operators grant or revoke company calendar publication for the listed members after recent MFA. Provision each workspace, operator and target in `workspace_calendar_publisher_delegations` through the migration owner. Optional expiry limits the operator's delegation. Revocation keeps existing events visible and immediately stops that member from publishing, editing or cancelling company events. [Calendar Publisher Administration API v1](apps/api/contracts/calendar-publisher-administration.v1.yaml)

| Workspace route under `/api/v1/workspaces/{workspace}` | Contract |
|---|---|
| `GET calendar/projects/{project}/participants` | Returns active project participant IDs, display names and the organizer flag to the project lead or a delegate. |
| `POST calendar/events` | Accepts `project_id`, `title` and either an ISO civil date in `event_day` or the timed schedule described below. A project event accepts optional `participant_ids`. An empty array invites only the organizer. The event and invitations commit together. An optional `description` accepts up to 2,000 characters. A UUID `Idempotency-Key` deduplicates creation. |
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

Run `pnpm test:oidc` with `KEYCLOAK_HOME` pointing to a clean, unpacked Keycloak 26.8.2 distribution and `JAVA_HOME` pointing to a Java 21 JDK. The harness copies the distribution to a temporary directory and starts an isolated Keycloak realm, PostgreSQL and a loopback SMTP sink. It exercises TOTP, initial enrolment, password recovery, signed back-channel logout and browser logout from Forma through Keycloak. Ports 54443–54446 must be available. The harness explicitly trusts its temporary TLS certificate.

## Deployment boundary

The production API requires a pre-provisioned PostgreSQL DB, a restricted login role named `dashboard_runtime`, an HTTPS `PUBLIC_ORIGIN`, and an OIDC issuer and client. A migration owner applies the numbered SQL files in `apps/api/migrations/` in order, once per database, transactionally. The local launcher automatically upgrades the initial schema and records applied files. Provision known issuer/subject identities and approved memberships using a separate administration identity. Register the exact callback `PUBLIC_ORIGIN/api/v1/auth/callback`. Supply `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID` and the provider-required `OIDC_CLIENT_SECRET` through environment-specific secret management.

The API uses the authorization-code flow with PKCE, state and nonce. Direct sign-in requires a subject already enabled in the core identity table. Invitation acceptance can provision a subject with a verified matching email. The API issues a host-only HttpOnly session cookie and uses Secure on HTTPS. Set `CORE_API_ORIGIN` for the Next.js rewrite at build time. The API listens on loopback for a same-host gateway. Use TLS and redact authorization callback queries, cookies and credentials in infrastructure logs.

Set `OIDC_ACCOUNT_ACTIONS=keycloak` to expose the Security Center password and authenticator actions after validating the selected realm. Configure the realm's `UPDATE_PASSWORD` and `CONFIGURE_TOTP` actions, fresh authentication policy and credential-event auditing. The existing callback URI and OIDC client are reused.

**Centro sicurezza → Revoca tutte le altre sessioni** ends the account's other active Forma sessions. Confirm the action using authentication from the past ten minutes. When another provider sign-in is needed, Forma binds it to the initiating session and asks the user to confirm revocation after returning. [Account Credential Actions API](apps/api/contracts/account-credentials.v1.yaml)

Set `OIDC_ACCOUNT_RECOVERY=keycloak` to enable **Hai dimenticato la password?** on the sign-in screen. In the trusted realm, enable **Forgot password**, configure SMTP and the recovery-token lifespan, and validate the eligible recovery addresses. Configure **Force login after reset** and preserve enrolled OTP factors in the password-only reset flow. Keycloak owns the emailed link and password form. After recovery, sign in again through Forma. [Keycloak recovery configuration](https://www.keycloak.org/docs/26.8.2/server_admin/#enabling-forgot-password)

Set `OIDC_BACKCHANNEL_LOGOUT=keycloak` to receive provider session termination. On the Keycloak client, turn off **Front channel logout**, set **Backchannel logout URL** to `PUBLIC_ORIGIN/api/v1/auth/backchannel-logout` and enable **Backchannel logout session required**. The tested client uses RS256 signatures, exposes the realm's HTTPS signing keys and includes the provider session ID at sign-in. Keycloak must reach the registered URL over TLS. When an account holder chooses to sign out other sessions during password reset, Forma processes the resulting Keycloak messages and revokes the corresponding local sessions. Sessions issued before enablement acquire a provider binding at their next sign-in. [Keycloak logout settings](https://www.keycloak.org/docs/26.8.2/server_admin/#_oidc-logout)

Set `OIDC_RP_LOGOUT=keycloak` and register the exact `PUBLIC_ORIGIN/` under **Valid post logout redirect URIs** to extend **Esci** to the Keycloak browser session. Forma ends its session and invalidates the pending sign-in before sending the browser to Keycloak for confirmation. An unavailable logout endpoint leaves the browser on the signed-out Forma page with a status message. [Keycloak RP-Initiated Logout](https://www.keycloak.org/docs/26.8.2/server_admin/#_oidc-logout)

Set the same 32-byte hex `AUTH_TRUSTED_CLIENT_IP_KEY` on each API instance to enable authentication issuance limits. Configure the trusted ingress gateway to overwrite `X-Forma-Client-IP` with one verified client address and restrict direct access to the web and API listeners. The API accepts the header from its loopback peer and keeps keyed digests in the shared database. Within each per-source minute the limits are 30 sign-ins, 12 invitation starts and 10 recovery starts. Rejected attempts return HTTP 429 with `Retry-After`. Missing or malformed gateway addresses return 503 when this control is enabled. Qualify the ingress chain and the provider's credential and abuse policies separately.

To enable membership administration and audit reads in an OIDC deployment, set `OIDC_MEMBERSHIP_MFA_ACR` to a value mapped to a mandatory multifactor step in the trusted provider. Forma checks the verified ID token claim and the recent authentication time. Provision lifecycle grants for each operator and target, and audit grants for each reader and workspace. [Keycloak ACR configuration](https://www.keycloak.org/docs/26.8.1/server_admin/)

Workspace invitation managers can issue and cancel 24-hour links. Acceptance uses the configured provider's `email` scope and a verified email claim. The invitation URL keeps its secret in the fragment until the browser submits it to the API. The membership directory supports combined name, status, role and team filters while showing workspace-wide membership totals. Provision workspace-local Admin records through the migration owner's `workspace_admin_roles` table. Each administrative action still requires its existing delegation.

The overview shows membership counts to directory readers and pending invitations to invitation managers with recent MFA. The cards open the corresponding section of workspace administration.

Under **Amministrazione workspace → Moduli**, an operator with a current per-module delegation and recent MFA can enable or disable Calendar and Notes. Calendar activation depends on Projects. Provision the scoped operators in `workspace_module_delegations` through the migration owner. Each actual change records a revision and audit event. Re-enabling a module makes its retained resources available under the current access policy. [Workspace Module Administration API](apps/api/contracts/workspace-module-administration.v1.yaml)

Under **Amministrazione workspace → Fuso orario**, an operator with a current delegation and recent MFA can save an IANA timezone. The migration owner provisions `workspace_timezone_delegations`. The timezone defaults to UTC and pre-fills the source zone for new timed company events. Project events use the personal setting. Viewers still see event times in their own profile timezone. [Workspace Timezone API](apps/api/contracts/workspace-timezone-administration.v1.yaml)

**Amministrazione workspace → Audit configurazione** shows changes to module enablement, company calendar publishing, storage quotas and workspace timezones. The migration owner provisions a finite `workspace_settings_audit_readers` grant for each authorized reader and workspace. Access requires recent membership MFA. [Workspace Settings Audit API](apps/api/contracts/workspace-settings-audit.v1.yaml)

In workspaces with the `finance` module enabled, **Spese** lets members save and edit personal drafts, filter by spending date and currency, and view separate totals for each currency. The local Studio Atlas fixture enables Finance. Receipt policy, submission, approval and administrative reporting remain in Phase 3. [Expenses API](apps/api/contracts/expenses.v1.yaml)

The personal profile has independent controls for calendar invitations and updates, task assignments, task deadlines and confirmed-event reminders. Muting calendar updates and task assignments hides those notices without removing access to the event or task. Re-enabling includes still-authorized notices and keeps their read state. [Profile API](apps/api/contracts/profile.v1.yaml)

Under **File → Gestisci quota**, a quota operator can set a workspace's storage quota within the delegated range. Provision a `workspace_storage_quota_delegations` row with the workspace, operator, maximum quota in bytes and optional expiry through the migration owner. Changes require recent MFA and are revisioned and audited. The minimum is the total currently charged, including uploaded files, pending reservations and trash.

For a first-time enrollee in Keycloak, an authorized identity operator creates the provider account with the recipient's email and an empty credential set. Configure realm SMTP and send a time-limited required-action email for `VERIFY_EMAIL` and `UPDATE_PASSWORD`. The recipient verifies the address and chooses a password in Keycloak, then signs in through the separate Forma invitation link. Issue that link to the same email address. Existing verified accounts can use the Forma link directly. Keep identity administration credentials in the IdP operator's environment. [Keycloak required-action email API](https://www.keycloak.org/docs-api/26.8.2/rest-api/#_put_adminrealmsrealmusersuser_idexecute_actions_email)

#### Invitation email

Set the same independently generated 32-byte hex `INVITATION_MAIL_TOKEN_KEY` on the API and the invitation mail worker to queue email on issuance. Supply it through environment-specific secret management. An API without that variable issues links for manual sharing. Managers can still copy the link when email is configured.

Apply migration 053 and provision a separate restricted PostgreSQL login for the worker. Grant it only `EXECUTE` on the three worker functions and insert one row per authorized workspace into `workspace_invitation_mail_delegations`. The migration owner manages these grants. For example, with an existing `forma_invitation_mail` login and a bound workspace ID:

```sql
GRANT EXECUTE ON FUNCTION pending_workspace_invitation_mail(integer),
  lock_workspace_invitation_mail(uuid,uuid),
  settle_workspace_invitation_mail(uuid,uuid,text) TO forma_invitation_mail;
INSERT INTO workspace_invitation_mail_delegations (workspace_id,login_name)
  VALUES (:'workspace_id','forma_invitation_mail');
```

In the worker environment set `INVITATION_MAIL_DATABASE_URL` to that login's connection string, `INVITATION_SMTP_URL` to the SMTP endpoint, `INVITATION_MAIL_FROM` to the approved sender address and `PUBLIC_ORIGIN` to the same canonical origin used by the API. Use an implicit TLS `smtps://` endpoint or an `smtp://` endpoint with STARTTLS. Non-production tests can use an unencrypted SMTP sink bound to `127.0.0.1`. Keep SMTP credentials and the worker database URL in the worker environment.

After compiling the API, schedule `node scripts/invitation-mail.mjs` to run periodically. Each run processes up to 10 due invitations by default. An optional numeric argument accepts a batch size from 1 to 25. The worker reports aggregate counts and queues temporary failures for up to three total attempts. **Sent** means the SMTP server accepted the message. SMTP acceptance followed by a database or worker interruption can cause a duplicate with the same Message-ID and single-use link. Drain pending mail before rotating the token key and keep the worker paused while reconciling invitation state after a restore. Qualify the deployment SMTP provider and repeat the initial credential and invitation flow in staging.

Production qualification is pending. Foundation still needs validation of deployed privileged-role MFA, invitation and recovery policies, administrative controls, audit retention and deployment hardening. The [progress register](PROGRESS.md) records implementation and product gate evidence.
