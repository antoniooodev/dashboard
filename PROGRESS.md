# Implementation and approval register

**Baseline** — 18 November 2026. SRS v1.0. Current state is **dashboard implementation in progress**. Verified full SRS modules: **0**.

## Phase status

| Phase | Status | Evidence or outstanding gate |
|---|---|---|
| 0 · Discovery | Full P0 architecture and sequence approved | [Architecture and decision register](ARCHITECTURE.md), [scope reconciliation and acceptance plan](PLANS.md). Workload, staffing and policy inputs pending. |
| 1 · Foundation | In progress | Local Git initialized on `main`. Private GitHub repository created at [antoniooodev/dashboard](https://github.com/antoniooodev/dashboard). Restricted PostgreSQL runtime, session checks and responsive shell implemented. Keycloak OIDC, password change, TOTP and verified-email invitation acceptance have local evidence. Privileged-role enforcement, automatic invitation delivery, initial account setup and recovery pending. |
| 2 · Productivity | In progress | Project and task workflows, structured notes and sharing, scanned files, workspace search, calendar scopes, notifications and operational dashboard indicators have local evidence. Cross-module Finance and Meetings references and full module gates remain open. |
| 3 · Management | In progress | A cold core restore, the delegated member directory and the delegated storage breakdown have local evidence. Selective online recovery, Finance and administrative write operations remain open. |
| 4 · Meetings | Not started | Capacity, revocation and media integration decisions pending. |
| 5 · Personal Vault | Not started | Engine evaluation, offboarding policy and independent security gates pending. |
| 6 · MVP release | Not started | Depends on verified P0 scope and operational readiness. |
| 7 · P1 extensions | Not started | Requires individual scope and acceptance evidence. |
| 8 · P2 extensions | Not started | Requires separate approval for each funded extension. |

## Approval record

The Owner accepted the proposed DEC-01 through DEC-12 directions on 19 November 2026. Missing numerical inputs, named reviewers and independent evidence remain tracked against each decision. The decision table in ARCHITECTURE.md specifies the recommended options, affected work and reviewers. Distinguish conditional approval from a deferred decision. Keep a successor entry for each revised decision.

| Decision or change | Disposition | Approver / date | Conditions and affected phase |
|---|---|---|---|
| Dashboard implementation using the proposed web/API/database boundaries | Authorized to proceed | Owner request, 2026-11-18 | Start the dashboard slice. Production release, specialist modules, providers, budgets and policies remain subject to their individual decisions. |
| Interface name (SRS §1, working title) | Forma approved | Owner, 2026-11-18 | Use Forma for the dashboard and its interface documentation. The SRS working title remains traceable. |
| Project roster and shared assignments (PROJ-02, TASK-01/04) | Approved | Owner, 2026-11-18 | Lead and explicit delegates manage roster and reassignment. Only the lead can manage delegation. Task sharing is explicit and personal notepads retain separate authorship. |
| Full P0 architecture, delivery sequence and proposed DEC-01–12 directions | Approved for implementation | Owner, 2026-11-19, “Accetto tutto, procedi” | Includes P0* Personal Vault with its independent gates. Provider selection, concrete workloads, monetary limits, staffing and audit results require actual values and evidence. |

## Evidence ledger

| Date | Scope | Evidence | Result and limits |
|---|---|---|---|
| 2026-11-18 | Discovery input | SRS v1.0, sections 1–18. SHA-256 `13c3b630955a6a3a44f40315e6c735d586574468e5fc651ce79ad8c8cf73b825`. | Source reviewed. Workspace inspection found no application code or local Git repository. |
| 2026-11-18 | Dependency review | Upstream requirements and tagged peer manifests linked in ARCHITECTURE.md. | Selected intersections checked on paper. A frozen dependency resolution, license acceptance, advisory scan and runtime tests remain open. |
| 2026-11-18 | Planning document checks | Compared SRS table IDs with expanded plan/architecture ranges, phase headings with status rows, source hash and local links. | Passed for all 175 source IDs, including 24 acceptance scenarios and 12 decision IDs, and all nine phases. This check establishes reference coverage only. |
| 2026-11-18 | Product checks | No application, migrations, deployable environments or test suites at this baseline. | No product tests executed. All module acceptance results pending. |

For each delivery, append the SRS/AC IDs, module owner, commit, environment, test command or CI run, outcome, unresolved defects and reviewer. Use **in progress** during implementation, **implemented, awaiting verification** when evidence is missing, and **verified** only after the applicable PLANS gate passes. Record release approvals separately.

## Dashboard delivery

- Implemented a local end-to-end slice of DASH-01–03, WS-03/04, TASK-01–03 and PROJ-01/03/04. Projects and tasks persist in PostgreSQL. Overview, search, deadlines and totals observe the same tenant and owner checks. Meetings, Expenses, Vault, full Calendar and administrative functions remain on the roadmap.
- The development launcher uses native PostgreSQL 18.6 through embedded-postgres because the Docker daemon is unavailable. The production database candidate remains PostgreSQL 17 pending qualification. The local browser fixture identity is isolated per session, loopback-only and unavailable in production. The production authentication path requires OIDC. Tested runtime is Node 22.23.5.
- Local HTTP checks against the running web/API/database confirmed receipt of four projects, 40 tasks and 14 daily samples for a new synthetic identity. Anonymous access returned 401. A different identity and a foreign mutation origin returned 403. Addressing the same task through a second workspace returned 404. A created project/task persisted on a fresh query. Concurrent writes with the same version returned 200 and 409, and the project count showed one completed task. Logout invalidated the cookie (401).
- At the initial dashboard revision, the workstation sandbox denied shared-memory allocation for the standalone integration test cluster and aborted local Chromium/WebKit processes. The later local verification below supersedes the initial test limitations.
- Static verification passed with `pnpm lint`, `pnpm typecheck` and `pnpm build`. GitHub Actions is configured to run the isolated PostgreSQL and Playwright suites on a Linux runner. The workflow has not run remotely.

## Personal security, workspace permissions and editable tasks

**Verified application revision** — `4dd0725` on 18 November 2026.

**Environment** — Local macOS arm64, Node 22.23.5, PostgreSQL 18.6, Playwright Chromium 1.63.0 driver, Keycloak 26.8.2 and Temurin 21.0.13. The private GitHub repository is configured as origin. The local launcher upgraded the existing database. New integration clusters exercised all migrations from an empty data directory.

| Scope | Executed evidence | Result |
|---|---|---|
| AUTH-01, AUTH-04, AUTH-05, §5.13 | `pnpm test:oidc` with a disposable TLS realm, synthetic human identities and PKCE S256. Successful TOTP challenge, invalid factor, denied unprovisioned identity, secure application cookie, rejected callback replay and core logout. Integration tests covered targeted revocation, idle and absolute expiry, and suspension followed by reactivation. | Passed locally for the exercised flows. Privileged-role MFA, step-up, recovery, verified recovery contacts and upstream SSO logout remain pending. |
| AUTH-06 | Profile name and IANA timezone edited through the browser and retained after reload. API suite covered peer isolation, invalid timezone, stale version and chart date boundaries. | Passed. Avatar, language and notification preferences remain open. |
| WS-03/04/05, PROJ-01, TASK-02, AC-03/04/05 | `pnpm test` ran 11 integration scenarios using real PostgreSQL. Coverage includes same-tenant privacy, scoped suspension, explicit project creation grants, disabled modules, concurrent replay, task field edits and version conflicts. | 11 passed. Administrative module configuration UI and broader delegation remain pending. |
| NFR-07/08 | `pnpm test:browser` ran on desktop and mobile viewports. The suite exercised editing, search, profile persistence, security events, themes, workspace switching and drawer keyboard focus. Axe checked the light overview, new-task dialog, dark overview and mobile agenda. | Passed in Chromium. Manual screen-reader review, the other supported browsers and full WCAG acceptance remain open. |
| Build and dependencies | Frozen dependency install, TypeScript, Oxlint, Prettier, optimized build, production dependency advisory scan. | Passed locally. The test-only OTPAuth and axe integrations are excluded from production dependencies. |

The 30-minute idle limit is a provisional application setting layered on the existing eight-hour absolute limit. Project-backed tasks require the projects module. New workspace memberships need an explicit project creation grant. The initial data migration preserves that ability for existing local fixture identities. Security-event and idempotency-receipt retention need an approved production policy.

## Personal deadline calendar and task notes

**Verified application revision** — `3c90dc3`, 18 November 2026. The Owner authorized the monthly Agenda layout, task notes and GitHub push. The Tasks module owns both the due dates and each private task's plain-text notepad. The calendar reads the existing authorized overview. Full Calendar and Knowledge Base release gates remain open.

| Scope | Acceptance evidence | Result |
|---|---|---|
| CAL-01 (personal monthly deadlines), TASK-03, DASH-02 | Chromium selected the current day, opened its task, navigated between months and crossed the year boundary by keyboard. New-task entry proposed the selected day. The second workspace showed its own empty calendar. | Passed on the local development service. Shared events, weekly scheduling and reminders remain on the roadmap. |
| TASK-02 (task notepad), WS-03/05, AC-03 | PostgreSQL integration checks exercised empty notes on existing tasks, concurrent conditional writes, re-read, clearing, invalid payloads, independent task revision, anonymous access, same-workspace peer privacy, a second workspace and disabled Tasks. | All 12 integration scenarios passed using the restricted runtime role. Full comments and TASK-05 links to knowledge pages remain pending. |
| NFR-07/08 | Playwright saved and reopened multiline notes after reload, preserved the local draft after a conflicting write and explicitly reloaded the stored text. The suite exercised desktop and mobile viewports, keyboard focus, light and dark themes and automated axe checks on the populated desktop calendar, notes dialog and empty mobile agenda. | Passed in Chromium. Manual assistive-technology and cross-browser qualification remain open. |
| Build and identity regression | Local macOS arm64, Node 22.23.5, PostgreSQL 18.6. Ran `pnpm lint`, Prettier on changed sources, `pnpm typecheck`, `pnpm test`, `pnpm test:browser`, `pnpm test:oidc` and `pnpm build`. | Local checks passed. The existing development database upgraded through migration 009 and the isolated integration cluster migrated from an empty directory. |

The [first Linux CI run](https://github.com/antoniooodev/dashboard/actions/runs/44339396406) passed the PostgreSQL, Keycloak and production build checks. Its browser test could not retrieve an intercepted response body from Chromium. The revised regression test opens the same task in two browser tabs and performs both competing saves through the visible editor.

## Task workflow and views

Application revision `4ed0ce0`, 18 November 2026. Tasks owns the six SRS §5.4 states, the urgent priority and versioned transitions. Task owners can move between all six states. Completed and cancelled tasks leave the active workload. Project progress continues to count all personal project tasks in the denominator.

| Scope | Executed evidence | Outcome |
|---|---|---|
| TASK-02/03, WS-03/05, AC-03/05 | Local macOS arm64, Node 22.23.5 and PostgreSQL 18.6. The existing local DB applied migration 010. The isolated cluster exercised all six states, old completion writes, independent tenant and peer denial, module disablement, concurrent transitions and completion counts. | All 13 integration scenarios passed. |
| TASK-03, DASH-01/03, CAL-01, NFR-07/08 | Playwright verified desktop drag-and-drop, the touch-accessible selector, the urgent priority filter, table editing, reload persistence, notes, cancellation, restored deadlines and isolation after changing project or workspace. Automated axe checks included desktop, mobile and a dark empty board. Local lint, formatting, typecheck, optimized build and real Keycloak login checks passed. | Verified for personal tasks. Team assignment and exact assignee filters depend on project grants. Broader browser and assistive technology qualification remain open. |

## Calendar periods and private workflow history

**Application revisions** — `d68cb0b` (CAL-01) and `62c304a` (TASK-04). The preceding task-board revision also passed the [Linux dashboard workflow](https://github.com/antoniooodev/dashboard/actions/runs/44389668431).

| Scope | Executed evidence | Outcome |
|---|---|---|
| CAL-01, NFR-07/08 | Real Chromium created a task due on 28 March 2027, selected it from the overview, opened the monthly agenda list and navigated the day and week views through the Europe/Rome daylight-saving transition. The browser exercised the adjacent month, empty workspace and dark mobile week layout. | Passed for personal task deadlines in the four views. Shared events, invitation delivery and RSVP remain pending. |
| TASK-04 (state history), AC-03/05 | With PostgreSQL 18.6 under the runtime role, tested effective transitions, no-op and stale writes, direct append denial, transactional rollback, cursor pagination, peer and cross-workspace privacy, module disablement and anonymous denial. The editor renders the transitions in the profile timezone. | All 14 integration scenarios passed. History starts at migration 011. State history retention and the future assignment event contract need separate decisions. |
| Local regression | Node 22.23.5 on macOS arm64. Ran lint, changed-source formatting checks, typecheck, PostgreSQL integration, Playwright with axe, and the optimized build. | Passed. The existing development database applied migration 011. |

At revision `62c304a`, project roster management and reassignment awaited the leadership and delegation decision. The approved policy and acceptance checks are recorded in PLANS.md.

## Project teams, delegation and reassignment

**Verified application revision** — `8b4df8c`, 18 November 2026. The Owner approved project-specific delegation. Projects owns the roster and grants. Tasks owns the sharing, versioned assignments, private notepads and assignment events. The overview displays assignment notifications against current access.

| Scope | Executed evidence | Outcome |
|---|---|---|
| PROJ-02, WS-03/05, AC-03/04/05 | Three synthetic signed-in identities exercised manager, delegate and ordinary member access, cross-project and cross-workspace denial, stale and concurrent roster writes, removal and re-addition, and revocation with Tasks disabled. | Passed on PostgreSQL 18.6 using the restricted runtime role. Only the lead changes delegation. Removing the assignee clears the assignment. |
| TASK-01/04, DASH-01, §5.10 | Verified explicit sharing, versioned reassignment, duplicate prevention, assignment history and recipient-only workload and notification projections. Private notes survived reassignment and remained separate for each author. Raw runtime-role checks confirmed notepad isolation and rejection of a manager's content edit on another assignee's task. | Passed. Task assignments here address existing workspace members. General invitations, offline channels and shared calendar events remain separate gates. |
| Migration and authentication | Rehearsed migration 012 on an isolated pre-collaboration database with stored private text, revision 7, disabled modules and projects with and without a creation receipt. The local database applied migrations 012–013. The Keycloak TLS/TOTP suite checked a fresh OIDC challenge, validated authentication time and rejection of the local-only confirmation route. | All 16 integration scenarios passed. Existing projects with no recorded creator need verified lead provisioning. The recent-authentication interval for these writes is ten minutes. |
| NFR-07/08 and build | Local macOS arm64 and Node 22.23.5. Chromium exercised explicit task sharing, the roster, delegation, assignment and removal from normal UI entry points. Axe checked the team dialog on desktop and mobile. `pnpm lint`, changed-source Prettier checks, `pnpm typecheck`, `pnpm test`, `pnpm test:browser`, `pnpm test:oidc` and `pnpm build` passed. | Verified for the exercised development flows. Production rollout, access-log retention and multi-workspace load qualification remain open. |

### Project Team discoverability and local fixture upgrade

PROJ-02 / AC-03 / NFR-07. Verified on the working revision based on `5eabb19`, on macOS arm64 with Node 22.23.5, embedded PostgreSQL and Chromium. The project list and the selected project's header both open Team. The overview supplies a lead-presence flag so a restricted user can distinguish an unassigned project from one managed by another member.

The development-only upgrade restored 132 historical Studio Atlas seed projects on the persistent development instance. One pre-existing project lacked sufficient provenance and retained its empty lead. A disposable upgrade rehearsal also checked that a later same-name copy remains unassigned, the original lead enters the roster, and a second repair changes zero rows.

All 16 integration scenarios, lint, formatting, type checking, build and browser acceptance passed locally. Chromium exercised the list entry and the mobile project header. A separate signed-in synthetic session checked both restricted explanations and observed zero roster requests when opening them. The production lead provisioning policy remains in effect.

## Project calendar invitations and RSVP

CAL-01–03, WS-03/05, AC-03/04, §5.10. Working revision based on `e55774b`, 19 November 2026. Delivered single-day project events, snapshot invitations to active team members, personal RSVP and a pending-invitation overview. The project calendar requires explicit module activation outside local development. Timed events with source timezones, editing, cancellation and reminders remain open.

| Environment and checks | Result |
|---|---|
| Real PostgreSQL 18.6, restricted runtime role and synthetic users across two workspaces | 17 integration scenarios passed. Calendar checks covered duplicate creation, conflicting payloads, concurrent and repeated RSVP, per-user privacy, range boundaries, invalid dates, role and module denial, invites after joining, removal, rejoining and access checks on command replay. Disabling Tasks preserved events. Disabling Calendar hid the overview invitations and denied listing and RSVP. |
| Chromium, macOS arm64, Node 22.23.5 | The browser created an event on the Europe/Rome spring clock-change date, responded from Agenda, found the response in the monthly list, reloaded the dashboard and opened a future invitation from the overview. The browser suite passed with desktop and mobile axe checks. Lint, source formatting, type checking, the real Keycloak authentication suite and the optimized build passed locally. |

## Personal task view filters

TASK-03, AC-03, NFR-07/08. Working revision based on `4668e88`, local macOS arm64 and Chromium. Verified project, exact status and priority together across list, table and Kanban, including empty intersections and a return to all projects. The project selector uses the existing scoped projection and project navigation. Other assignees' workloads remain outside the personal task views.

## Event changes, cancellation and participant updates

CAL-02/03, AC-03/04, §5.10, NFR-07/08. Calendar changes on top of `c93d76f`, 19 November 2026. Migration 015 gives existing events revision 1, keeps their RSVP tokens valid and publishes invitee-scoped projections under the runtime role. A project manager must also hold an event invitation. A date change invalidates earlier responses. Cancellation is terminal and retains an accessible entry for participants. The overview coalesces unread changes by event and checks recipient access at read time.

| Executed checks | Result |
|---|---|
| PostgreSQL 18.6 and NestJS, two workspaces, active member, lead and delegated manager | 18 integration scenarios passed. Verified stale and simultaneous edits, retry deduplication, date reconfirmation, cancellation, update acknowledgement, revoked access and disabled Calendar. |
| Chromium desktop and mobile, synthetic users, local macOS arm64 | The automated suite created, edited, moved and cancelled an event, kept a conflicting draft until explicit reload, and verified the read-only cancelled details. Mobile axe passed. Two separate signed-in browser contexts also exercised recipient-only notices, acknowledgement persistence, restricted detail controls and the accessible mobile inbox. |
| Build and authentication | Lint, changed-source formatting, type checking, optimized build and the real Keycloak OIDC/TOTP regression passed locally. Timed events, reminders and external notification delivery remain separate work. |

## Timed project events

CAL-01/02/03, AC-03/04, NFR-07/08. Working revision based on `c497f6a`. Migration 016 preserves the all-day representation and adds an exclusive UTC interval and IANA source zone for timed events. Calendar entries use the viewer’s profile timezone for range membership, inbox navigation and display. The editor uses the source timezone. Changes to the interval or source zone require a new RSVP.

| Environment and checks | Result |
|---|---|
| PostgreSQL 18.6 with the restricted runtime role and two synthetic participants | All 19 integration scenarios passed. The timed-event checks exercised a 45-minute zone offset, exclusive midnight, a one-minute extension across midnight, idempotent creation and edits, validation, schedule conversion, RSVP invalidation, cross-workspace denial and roster revocation. |
| Chromium desktop and mobile | The form rejected a nonexistent Rome spring time. On the repeated autumn hour the browser selected distinct occurrences for the two endpoints and verified the exact stored UTC timestamps. Reopening preserved both selections. Extending the event across midnight made it visible the next day. Switching the profile to New York moved the displayed start to the previous date and kept the editor in Rome time. Axe checks passed on the occurrence selector and mobile edit form. |
| Build and dependency checks | Local macOS arm64, Node 22.23.5. Lint, formatting checks, type checking, optimized build and Keycloak OIDC/TOTP passed. The dependency lock pins the ISC-licensed Temporal polyfill at 0.5.1. The production dependency audit reported zero advisories. [Temporal timezone semantics](https://tc39.es/proposal-temporal/docs/zoneddatetime.html) |

## In-app reminders for timed project events

CAL-02/03, §5.10 P0, WS-03/05, AUTH-05. Calendar and Dashboard working tree based on `a794e02`, 19 November 2026. The visible overview checks every 30 seconds for accepted project invitations whose start falls in the next 15 minutes. Reminders link to the current event. The calendar projection evaluates the latest schedule, RSVP and access on every read. Migration 017 preserves the existing session lookup and adds a passive lookup for the reminder request.

| Local environment and checks | Result |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6, restricted runtime role, `pnpm test` | 19 scenarios passed. Covered all RSVP states, all-day exclusion, events outside the window or already started, ordering, rescheduling, cancellation, workspace isolation, roster removal and disabled Calendar. Passive reads preserved the last activity timestamp and rejected an idle-expired session. |
| Chromium, real API and PostgreSQL, `pnpm test:browser` | Opened the reminder from the overview and verified the event title in Agenda. Cancelled the event in a separate request and observed the card disappear automatically in the open overview. Desktop and mobile regression and axe checks passed. |
| Build and identity | Lint, formatting checks on changed sources, type checking, optimized build and the Keycloak OIDC/TOTP suite passed locally. |

Scope is the visible overview and confirmed timed project events. Persistent notification history and read state under §5.10 remain open. Configurable reminder timing belongs to P1. Full Calendar acceptance and release review remain pending.

## Full P0 scope and release status — 19 November 2026

The Owner requested completion of the entire P0 on 19 November 2026. This establishes the delivery scope. The subsequent Owner approval extends the architecture and plan to the entire P0. Provider commitments, missing policy values and production release evidence remain open. The SRS tables contain 61 individually numbered P0 requirements and 10 P0* Personal Vault requirements. The prose requirements and cross-cutting gates apply in addition.

| Delivery area | Current evidence | Remaining acceptance work |
|---|---|---|
| WS-01–05, AUTH-01–08, §5.13 | Local tenant-scoped reads/writes, module checks, OIDC/TOTP, session revocation, profile and security events | Workspace lifecycle and holdings, full role and MFA matrix, identity invitations, recovery contacts, verified reset and account protection |
| DASH-01–03, PROJ-01–04, TASK-01–05, CAL-01–04, §§5.10–5.12 | Projects, project teams, task states and assignments, scoped search, calendar views, project invitations, timed events and notifications have local evidence | Complete project/task fields, sharing and linked resources, company calendar and visibility, notification sources, search and metrics across remaining modules |
| NOTE-01–05, FILE-01–05 | Private notepads, structured pages and revisions, live reader ACLs, team management, Markdown export, scanned TXT/PNG files, personal/project/workspace folders, read and edit permissions, atomic replacement, storage search, usage history, trash, delegated retention and cold object recovery | Staging, production provider and backup qualification, capacity testing and independent release evidence |
| FIN-01–04, ADM-01–08, OWN-01–05 | Dashboard project delegation and membership enforcement | Expense workflow, scoped admin/Owner consoles, audited governance and recovery rehearsal. DEC-05/10/11 specify policy inputs |
| MEET-01–05 | Calendar invitation and RSVP contracts | Media integration, meeting authorization, participant removal, moderation and capacity measurements under DEC-02/09 |
| VAULT-01–10, §6.9 | Architecture proposal | Engine/license, ownership and recovery decisions, isolated implementation, independent review, penetration test and remediation under DEC-06–08/12 |
| SEC-01–14, NFR-01–12, §§15.2–15.3 | Local PostgreSQL, Chromium accessibility and Keycloak checks in the delivery ledger | Isolated staging, representative loads and devices, operational monitoring, restoration, privacy/security approvals, independent review and production sign-off |

### Calendar notification history, reminder preferences and workspace search

Working tree based on `a794e02`. Calendar, Identity and Dashboard. SRS CAL-03, AUTH-06, §§5.10–5.11, WS-03/05 and AC-03/04. Migration 018 records calendar revisions in the event transaction. The caller sees invitations and changes authored by other users while their invitation is valid. Read progress is personal and monotonic per event. Cursor pagination uses opaque IDs and both the cursor and returned rows pass current authorization. The user's confirmed-event reminder preference applies on the server. Workspace search filters the existing authorized project and task results by type and exposes the next group of tasks.

| Local environment and checks | Result |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6, restricted runtime role, `pnpm test` | All 19 scenarios passed. History checks exercised old acknowledgements, retries, scoped pagination over 31 event revisions, actor filtering, tenant denial and roster removal. Preference checks covered isolation, type validation and preservation on writes by existing clients. |
| Chromium with real web/API/database and synthetic users | The notification center passed its axe check. A two-identity mobile run acknowledged an invitation, reloaded, opened the event, revoked membership and confirmed the history disappeared. Profile controls disabled and re-enabled reminders across reload. The full browser suite passed, including type filters, the empty intersection and loading all 40 personal task results. |
| Build and identity | Lint, changed-source formatting, type checking, optimized build and the real Keycloak OIDC/TOTP suite passed. The OpenAPI YAML parsed with its internal references resolved. |

Historic events retain their invitation and last available change. Earlier edits and original invitation timestamps were never recorded. Calendar history and reminder settings cover part of §5.10. Task deadlines, assignments, approvals, security and a unified inbox remain open. Searchable note pages and file metadata depend on their owning modules. Independent release review is pending.

### Personal pages and subpages

Working tree based on `a794e02`, 19 November 2026, Notes and Dashboard. NOTE-01, private visibility under NOTE-03, NOTE-04/05, §5.11 and WS-03/05. Migrations 019–020 add an independently enabled Notes module. The module owns its pages and append-only revisions. Creation binds immutable parents to the same workspace and owner. Acknowledged writes and their history commit together. The API rechecks access to each search, detail, historical read, write and Markdown export.

| Local environment and checks | Result |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6, restricted application role, `pnpm test` | All 20 integration scenarios passed. Notes covered idempotent creation, conflicting requests, immutable parentage, subpage creation, archival, restoration, concurrent edits, revision replay, historical recovery, tag validation, favorites and compatible writes. A second member and a second tenant could not obtain private contents, history or exports. A disabled Notes module denied listing and creation. |
| Chromium against the real web/API/database, `pnpm test:browser` | Created, edited and recovered a private page, duplicated it, archived and restored the copy, persisted tags and a favorite, searched by body text, followed the search result, downloaded and checked the Markdown filename and content. A conflicting update preserved the draft until explicit reload. The browser created a subpage, and both desktop and mobile editors passed automated accessibility checks. |
| Build and identity | Type checking, optimized build, lint and Keycloak OIDC/TOTP passed locally. The Notes OpenAPI contract parsed with resolved internal references. |

The initial editor accepts plain text. Structured blocks, attachments, named/team/project/workspace sharing and independent WCAG/release review remain open. Archiving is per page. Duplication copies a single page and its tags, and each copy starts its own history.

### Cold recovery rehearsal for the core

NFR-05 and the core recovery portion of §14.2. Working tree based on `a794e02`, local PostgreSQL 18.6 on macOS arm64. `pnpm test:restore` used two synthetic identities, two disposable PostgreSQL data directories and the real API. It stopped the source, copied the PostgreSQL data directory, restored to a second port with separately supplied test credentials, cleared sessions and login flows, and supplied fresh disposable test sessions. The recovered database preserved two versions of a private page, tags and a favorite, project IDs in two tenants, a suspended membership and same-workspace read restrictions. Old session cookies returned 401. The local restore and post-restore checks took 819 ms on this fixture.

The command is included in CI. This exercise covers a stopped core database and a consistent snapshot. Remaining recovery checks include point-in-time recovery, post-snapshot revocations, selective tenant restoration, object storage, encrypted vault persistence and production RTO/RPO. Staging, workload inputs, the independent vault gates and release sign-off remain outstanding.

### Structured private note pages

NOTE-02, NOTE-04/05 and §5.11. Notes working tree based on `a794e02`, 19 November 2026. Migration 021 adds nullable ProseMirror JSON to pages and revisions. Existing text and historical revisions keep their original representation. The API validates the structure and link destinations, derives searchable text and serializes Markdown. Formatting changes participate in the same optimistic write and revision transaction as text changes. Existing clients can update metadata while preserving the document; replacing its text through the legacy contract creates a plain-text revision.

| Environment and checks | Result |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6, restricted application role, `pnpm test` | All 21 scenarios passed. Block checks covered headings, both list types, checklist state, quotations, code, rectangular tables, HTTP(S) links, Markdown export, text search, repeated saves, stale writes, legacy edits, restoration and 50,000 multibyte characters. Invalid schemas, unsupported links, out-of-range headings and irregular tables were rejected. |
| Chromium desktop and mobile, `pnpm test:browser` | The suite converted a private subpage, edited and checked an item, reopened the saved document, inserted a link, expanded a table to three rows and three columns and passed the mobile editor axe check. |
| Build, recovery and identity | Lint, changed-source formatting, type checking, optimized build and real Keycloak OIDC/TOTP passed. The cold restore recovered both the structured document and its revision. The production dependency audit reported zero known advisories. The existing axe peer warning concerns the pre-existing Playwright prerelease resolution. |

The Notes contract is version 1.1.0. File attachments under NOTE-02 depend on authorized Storage and scanning. Shared Notes visibility and full release acceptance remain open.

### Notes sharing, workspace teams and private attachments

Working tree based on `a794e02`, local macOS arm64, 19 November 2026. Migrations 022–028, Notes API v1.3.0 and Workspace Teams API v1.0.0 cover NOTE-02/03/05 and attachment-related portions of FILE-01–05. An owner can grant current-page reading to named members, a workspace team, a project roster or the workspace. Team administration requires explicit delegation. Roster and audience changes check recent authentication, serialize concurrent changes and record audit events. Reading a page preserves the independent scope of its parent, subpages, history and files.

The local storage environment uses SeaweedFS S3 and ClamAV in a separate Colima profile. Clean UTF-8 text and PNG uploads reserve quota and pass a live scan before publication. Each new download checks the current page and file grants and verifies the content digest. Pending, trashed and active files count toward quota. An eligible permanent removal records its intent before deleting the object, allowing retries after an interrupted deletion. Synthetic workspaces use 100 MiB and 30 days. Production limits, deletion holds and retention periods belong to the workspace policy. The application displays usage and the 80% threshold to explicitly delegated storage managers.

| Local verification | Evidence |
|---|---|
| Restricted PostgreSQL role and pooled API sessions | 24 scenarios passed with real storage and scanner configured. Tests include cross-workspace denial, private parents, hidden history, permission conflicts, stale authentication, roster removal, suspended owner, file grant revocation, scan rejection with the harmless EICAR test fixture, quota contention, retention hold, recovery, interrupted purge and final cleanup. |
| Desktop and mobile Chromium | Separate sessions exercised the author's sharing controls, the recipient's read-only view and closing the view on revocation. Browser checks covered team creation, file upload and download, trash, restore, file sharing and accessibility. |
| Cold recovery | A private fixture was copied from the stopped source workload's S3 bucket to a local snapshot and restored to a separately created bucket. The restored API recovered the bytes with a new owner session and denied the old cookie and the other workspace member. |
| Dependency and identity checks | The frozen lockfile passed the package manager supply-chain checks. Production dependency audit reported zero known advisories. Lint, formatting of changed source, type checks, optimized build, Keycloak OIDC/TOTP, PKCE, callback replay rejection and logout passed locally. The normal development launcher loaded the local service configuration and served a scanned upload. |

Release status remains in progress. Standalone personal/project/workspace folders and file editing, admin usage trends, retention processing at scale, production storage configuration and independent acceptance remain open. The full P0 status table above also tracks identity and governance, Finance, Meetings, Vault and staging qualification.

### Standalone file library and retention processing

FILE-01–05, §5.11, ADM-05 and NFR-05. Working tree based on `a794e02`, 20 November 2026. Migrations 029–031 and the Storage API v1.0.0 add standalone folders, workspace and live project-roster scope, reader/editor roles, stable file URLs and revision-checked replacement. Search checks the current folder grant and excludes trashed and pending content. Daily UTC byte deltas are updated in the same transaction as file metadata and include both library files and Notes attachments.

The retention worker processes an explicit workspace and bounded batch under a registered service login. It checks the current delegation and policy again while deleting objects. A storage outage leaves recoverable intent. A deletion hold stops subsequent attempts. An optional pending-upload expiry reclaims abandoned reservations. Production delegation, scheduling and object-store permissions require environment-specific provisioning.

| Verification on macOS arm64, Node 22 and PostgreSQL 18 | Evidence |
|---|---|
| API and database | All 26 integration scenarios passed with the restricted API role, isolated S3 service and ClamAV. Cases included a second tenant, same-tenant readers/editors, folder scope change and immediate revocation, stable downloads after competing edits, previous bytes in trash, shared quota, restricted usage trend, search visibility and stale revisions. |
| Retention | Tested with a separate synthetic PostgreSQL login. The runtime role could not reserve work. The worker could not read the file table. An unassigned tenant, unexpired retention and a legal hold prevented deletion. A failed S3 operation was retried after reopening the policy, removal was audited, and pending upload expiry released the quota. |
| Recovery | The cold restore recreated three objects in a separately provisioned bucket. Through the restored API the author read the replaced file and restored its previous bytes from trash. Another active member was denied and old cookies were invalidated. |
| Web and build | Chromium exercised folder creation, scoped access changes, upload, replacement, download and workspace search through the web UI. The usage report was exercised with a delegated user. Type checks, lint, optimized build and Keycloak OIDC/TOTP passed. The dependency audit reported zero known advisories. |

The local library accepts validated TXT and PNG files up to 2 MiB. The approved full P0 scope still includes the open product and release items in the status table. Provider lifecycle behavior, backup expiry, staging load and independent acceptance remain outstanding.

### Task links to pages, files and events

TASK-05, CAL-04, WS-03/05 and AC-03/04/05. Tasks and Dashboard working tree based on `a794e02`, 20 November 2026. Migration 032 and Task Links API v1.0.0 add task-owned references to Notes pages, Calendar events, Storage library files and Notes attachments. The task editor can search eligible resources, add a link, open the original resource and remove the link independently of task details. The existing project reference opens the project view. Resource titles and IDs are returned only when the caller can currently read both the task and the resource.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 28 integration scenarios passed. Exercised concurrent adds, replay after deletion, stale removal, task handoff, same-workspace and cross-workspace denial, live note grant and calendar roster revocation, direct RLS reads, scanned downloads, trash, restoration and archived attachment parents. |
| Chromium with real web, API, database and storage, `TEST_ATTACHMENTS=1 pnpm test:browser` | Added and opened a page and an event, downloaded a linked file through the normal endpoint, removed the page link and verified its absence. Automated accessibility checks passed for the panel on desktop and mobile. The full browser regression passed. |
| Build, identity, contract and recovery | Lint, formatting of changed sources, type checking, optimized build, real Keycloak OIDC/TOTP and the cold core and object restore regression passed. The Task Links OpenAPI YAML parsed with its internal references resolved. |

Meeting references depend on Phase 4. Staging and independent release acceptance remain open. [Task Links API v1](apps/api/contracts/task-links.v1.yaml)

### Unified calendar and assignment inbox

TASK-04, CAL-03, §5.10 P0, WS-03/05 and AC-03/04. Working tree based on `a794e02`, 20 November 2026. Migration 033 gives each assignment event a stable notice ID. The personal inbox combines the current recipient's latest assignment notices with authorized calendar notices for the selected workspace. Read acknowledgements for assignments are personal and idempotent. Reassignment creates a new unread notice for the new recipient and removes the prior recipient's notice. The calendar API retains its existing read revision.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 under the restricted runtime role, `pnpm test` | All 29 scenarios passed. Covered combined chronological paging, recipient and workspace isolation, concurrent acknowledgements, reassignment, stale notice IDs and roster revocation. |
| Chromium with synthetic organizer and recipient, `TEST_ATTACHMENTS=1 pnpm test:browser` | Both notice sources appeared in the same mobile inbox. Each could be acknowledged independently. The task receipt survived reload, the notice opened the current task, and revocation removed both notices after refresh. The full browser regression and automated accessibility checks passed. |
| Build, identity, contract and recovery | Lint, formatting, type checking, optimized build, real Keycloak OIDC/TOTP, and the cold core and object restore regression passed. The Notifications OpenAPI YAML parsed with its internal references resolved. |

Task deadlines, approval notices, account-security notices and staging acceptance remain open. [Notifications API v1](apps/api/contracts/notifications.v1.yaml)

### Task deadline notices and profile preference

TASK-02, AUTH-06, DASH-01, §5.10 P0, WS-03/05 and AC-03/04. Working tree based on `a794e02`, 20 November 2026. Migration 034 and Notifications API v1.1.0 show open tasks from the due date in the recipient's profile timezone. The deadline becomes overdue on the following civil date. Completion and cancellation hide the notice. The inbox uses the latest task title and active recipient. A changed due date or recipient gets a new unread notice. The read receipt survives reopening an unchanged deadline and toggling the deadline preference off and on.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 under the restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 30 scenarios passed. Tested opposite civil dates, future and overdue tasks, dismissal on completion and cancellation, concurrent read retries, stale notice IDs, legacy profile updates, tenant isolation and reassignment. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | Verified all three notice sources in one mobile inbox, independent deadline acknowledgement, persistence after reload, opening the task, disabling and re-enabling deadlines in the profile, and removal on roster revocation. Automated accessibility and the full browser regression passed. The scrollable sidebar keeps the profile reachable at 1280 × 720. |
| Build, identity, contract and recovery | Lint, formatting, type checking, optimized build, real Keycloak OIDC/TOTP and the cold core and object restore regression passed. The versioned OpenAPI document parsed with its internal references resolved. |

Approval notices, account-security notices and staging acceptance remain open. [Notifications API v1.1](apps/api/contracts/notifications.v1.yaml)

### Account security notices

AUTH-05, §5.10 and §5.13 P0. Working tree based on `a794e02`, 20 November 2026. Migration 035 and Notifications API v1.2.0 expose sign-in, sign-out and session revocation notices in the personal inbox. The account scope is available without a workspace membership. Read state follows the identity across sessions and workspaces. The Security Center opens the exact event from a notice, including events older than the recent history. Identity binds all writes to the authenticated or terminating session subject. Both event and receipt access enforce account ownership through PostgreSQL row-level security.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 31 scenarios passed. Covered unauthenticated requests, other-account and cursor denial, missing database identity context, concurrent reads, session rotation, older events, repeated revocation and logout. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | Verified acknowledgement, opening the exact Security Center event, retained read state after workspace switch, operation without memberships and accessibility. The full browser regression passed. |
| Build, identity, contract and recovery | Lint, formatting, type checking, optimized build, real Keycloak OIDC/TOTP including notice listing and detail with no workspace membership, and cold core and object restore passed. The Notifications OpenAPI document parsed with its internal references resolved. |

Approval notices depend on the approved Finance workflow and policy inputs under DEC-10. Additional upstream account events depend on their owning Identity capabilities. Staging acceptance remains open. [Notifications API v1.2](apps/api/contracts/notifications.v1.yaml)

### Task descriptions, start dates, tags and checklists

TASK-01/02, WS-03/05 and AC-03/05. Tasks working tree based on `0ed9a32`, 20 November 2026. Migration 036 adds optional civil start dates and bounded descriptions, tags and ordered checklist items. The editor fetches the task details and revision together. The normal create and edit forms save all four fields. Old create receipts remain replayable and older update clients preserve omitted values. A start date cannot follow the due date. Checklist changes participate in the same optimistic task revision as other details.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 32 scenarios passed. Covered legacy creation and edits, idempotency, invalid dates and input, concurrent saves, same-tenant and cross-tenant reads, assignment changes, and a project manager's denied direct SQL edit after handing off a shared task. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | Created a task with all four fields, reopened it, checked and removed checklist items, and verified the persisted result. Desktop and mobile accessibility checks and the full browser regression passed. |
| Build, identity, contract and recovery | Lint, formatting, type checking, optimized build, real Keycloak OIDC/TOTP and the cold core and object restore regression passed. The versioned Task Details OpenAPI document parsed with its internal references resolved. |

Task comments and direct attachment uploads remain open. Staging acceptance is pending. [Task Details API v1](apps/api/contracts/task-details.v1.yaml)

### Task comments and direct attachments

TASK-02, FILE-01–05, WS-03/05 and AC-03/04/05. Tasks and Storage working tree based on `0ed9a32`, 20 November 2026. Migrations 037–038 add paginated, append-only comments and direct task attachments. Current task readers can participate from the task editor or the project roster's shared-task view. Current task editors can upload validated TXT or PNG up to 2 MiB. Files stay private to the uploader until they explicitly share them with current task readers after fresh authentication. An uploader who retains task access can manage their own files after handoff. Trashing revokes sharing, and a restored file is private. The existing quota, scanning, digest verification and retention worker apply to the new file parent.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 33 scenarios passed. Covered concurrent comment retries, pagination, same-workspace and cross-workspace denial, task handoff, independent file grants, stale share revisions, revocation, trash and restore. The delegated worker removed a task object and verified that its storage key was gone. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | Posted from the task editor and the project team, uploaded and downloaded an attachment, and verified the sharing control and desktop/mobile accessibility. The full browser regression passed. |
| Build, identity, contract and recovery | Lint, formatting, type checking, optimized build and real Keycloak OIDC/TOTP passed. The versioned contract parsed with its internal references resolved. The cold recovery drill restored a task comment and private attachment and denied the same-workspace peer. |

Staging acceptance remains open. [Task Conversation API v1](apps/api/contracts/task-conversation.v1.yaml)

### Project metadata and planning dates

PROJ-01, PROJ-02, WS-03/05 and AC-03/05. Projects working tree based on `0ed9a32`, 20 November 2026. Migration 039 and Project Details API v1 add project codes, descriptions, status and optional civil start and end dates. Codes are normalized to uppercase and are unique within each workspace. Legacy projects and requests receive deterministic automatic codes. The detail view shows the current lead. The lead can save versioned changes, and the project team retains its independent revision. Status is descriptive, including the archived value.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 34 scenarios passed. Covered legacy creation and retries, case normalization, same-workspace duplicate codes, the same code in a second tenant, invalid dates, concurrent edits, API and direct SQL denial for delegates, and independent team revisions. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | Created a project with manual code and dates, corrected an invalid date range, opened its card and edited planning details on mobile. Desktop and mobile accessibility checks and the full browser regression passed. |
| Build, identity, contract and recovery | Lint, formatting, type checking, optimized build and real Keycloak OIDC/TOTP passed. The OpenAPI contract parsed with its internal references resolved. The cold restore recovered the project metadata and distinguished the lead's edit capability from a same-workspace peer's. |

Staging acceptance remains open. [Project Details API v1](apps/api/contracts/project-details.v1.yaml)

### Project overview and company calendar

PROJ-03/04, CAL-01/02, WS-03/05 and AC-03/04/05. Working tree based on `0ed9a32`, 20 November 2026. The project overview links authorized tasks, notes, events and files to their source views. It computes progress over visible tasks, excluding cancellations. It returns up to 20 items per resource type and 10 recent activities. Migration 042 adds the Notes projection for project-shared pages. Migration 040 adds workspace-wide events and the explicit publishing grant. Active members at publication receive invitations. Members added later can see the event and its changes in the calendar. Only current invitees can RSVP or read participant notices.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 36 scenarios passed. Verified live task and linked-resource visibility, progress with cancelled tasks excluded, same-workspace and cross-workspace isolation, project roster revocation, publisher revocation, module disablement, company event edit and cancellation retry, and notice isolation for members who join after publication. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | Opened the project overview, checked progress, recent activity and the file link, and opened a linked note. Published a company event, filtered the daily agenda and opened the event details. The full browser regression passed with desktop and mobile accessibility checks. |
| Contracts, build, identity and recovery | Both OpenAPI contracts parsed and resolved their local references. Lint, source formatting, type checking, optimized build and real Keycloak OIDC/TOTP passed locally. A cold PostgreSQL and object-store restore recovered the overview and company invitation under the restricted role, preserving the peer's lack of private task access and event edit permission. |

Meeting and expense resources enter with their owning phases. The local fixture provisions a publisher grant for eligible synthetic users. The scoped administration flow for granting and revoking production publisher access and staging acceptance remain open. [Project Overview API v1](apps/api/contracts/project-overview.v1.yaml) · [Calendar Events API v1](apps/api/contracts/calendar-events.v1.yaml)

### Workspace search, calendar scopes and dashboard metrics

§5.11 P0, CAL-01, DASH-03 and §5.12 P0, with WS-03/05 and AC-03/04. Working tree based on `0ed9a32`, 20 November 2026. Search uses live, workspace-scoped text matching for project names, codes and descriptions, task titles, descriptions and tags, page titles, content and tags, and file names and folder metadata. It pages by resource kind and ID and opens canonical resource actions. The agenda exposes personal deadlines, all-project and single-project commitments, and company events across its four views. Dashboard indicators link to visible projects, filtered personal workload or delegated storage usage. Each refresh timestamps the counts. The due-soon period starts on the current civil date in the viewer's saved timezone and covers seven days including that date.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 38 scenarios passed. Added tests for typed search cursors, pagination, literal matching, canonical downloads, grant revocation, same-workspace and cross-workspace denial, seven-day boundaries, workload visibility and delegated storage totals. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed, including search pagination and resource navigation, indicators opening the project, due-task and storage views, company event publication, and switching from personal deadlines to all-project, single-project and company scopes. The suite included desktop and mobile accessibility checks. |
| Focused Chromium | Verified search pagination and navigation from project-code and note-body matches with a mobile axe check. Verified personal, project and company filters in the four calendar views and after a workspace switch. A 97-character project name fits a 390 px mobile viewport. The mobile task list and Kanban respected the KPI date interval. |
| Static checks, build, identity and recovery | Formatting on changed source files, lint, type checking, the optimized build, real Keycloak OIDC/TOTP and the cold core and object restore regression passed. Both OpenAPI contracts parsed with their local references resolved. |

Active, invited and suspended user counts depend on scoped membership and invitation management. Staging and representative performance acceptance remain open. [Workspace Search API v1](apps/api/contracts/workspace-search.v1.yaml) · [Dashboard Metrics API v1](apps/api/contracts/dashboard-metrics.v1.yaml)

### Member directory, storage usage and provider credential actions

ADM-01/05, FILE-04, AUTH-04/08 and §5.12–5.13 P0, with WS-03 and AC-02/03/04. Working tree based on `0ed9a32`, 20 November 2026. Migration 043 adds a workspace-local directory delegation with optional expiry. The administration panel shows registered, active and suspended membership totals and a name and state filter. Migration 044 adds charged bytes by Notes, Tasks and file library. Within each category the breakdown covers published files, pending reservations and trash. Migration 045 binds Security Center password and authenticator flows to the initiating session. Deployments can enable the actions when using a qualified Keycloak realm.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 40 scenarios passed. Checked directory pagination, filters and total counts, expired and revoked directory grants, storage byte reconciliation with quota and trend, private file metadata isolation, same-workspace and cross-workspace denials, and the disabled credential action in local fixture mode. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed with desktop and mobile accessibility checks. Opened the delegated directory, exercised name and state filters, checked its absence for a peer and opened the storage categories beside the existing trend. |
| Focused Chromium | Verified directory filters, workspace switch, same-workspace peer denial, and mobile accessibility at 390 px. Verified an uploaded file moving from active usage to trash while its charged total and UTC history remained visible. |
| Keycloak 26.8.2, Java 21 and local TLS, `pnpm test:oidc` | Changed a synthetic password, authenticated with the replacement password and enrolled a new TOTP. Verified fresh provider authentication, denial for a different provisioned account and a missing initiating session, session rotation and callback replay denial. |
| Contracts, build and recovery | Formatting, lint, type checking and the optimized build passed. The contracts parsed with their local references resolved. The cold core and object restore recovered membership results and category totals for the delegate and denied the same-workspace peer. |

Invitation totals, role and team filters, membership changes, privileged MFA policy, verified recovery contacts and staging acceptance remain open. [Member Directory API v1](apps/api/contracts/member-directory.v1.yaml) · [Storage API v1.1](apps/api/contracts/storage.v1.yaml) · [Account Credential Actions API v1](apps/api/contracts/account-credentials.v1.yaml)

### Workspace membership suspension and reactivation

ADM-02, AUTH-08, AC-02/04 and the mutation audit portion of ADM-07. Working tree based on `0ed9a32`, 20 November 2026. Migration 046 adds a target-specific lifecycle grant, a membership status revision and a restricted append-only audit table. The directory displays the available action per member and asks for explicit confirmation. The status command checks active workspace membership, directory access, the target grant and recent multifactor authentication. OIDC deployments enable the actions by configuring an MFA ACR. The local fixture grants actions only for the synthetic collaborator.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 41 scenarios passed. Suspension denied fresh overview, search, note and download requests. Reactivation restored eligible access, and the other workspace stayed accessible on the original session. Checked expired and revoked grants, protected administrators, stale revisions, duplicate concurrent requests, stale or unverified authentication, direct database denial and one audit entry per transition. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed. Suspended and reactivated the synthetic collaborator from the mobile administration panel, verified the status feedback and ran accessibility checks on the confirmation controls. |
| Keycloak 26.8.2, `pnpm test:oidc` | Verified the membership sign-in request includes the configured ACR and fresh authentication parameters. The test realm's ordinary session had no membership MFA assurance. Regular sign-in, password change, TOTP enrollment and callback security passed. |
| Build, contracts and recovery | Lint, source formatting, type checking and the optimized build passed. The directory contract parsed with its internal references resolved. The cold core and object restore regression passed with migration 046. |

Invitations, permanent revocation, the workspace audit viewer, the production realm's privileged MFA mapping and staging acceptance remain open. [Member Directory API v1.1](apps/api/contracts/member-directory.v1.yaml)

### Workspace membership audit viewer

ADM-07, AUTH-08, WS-03, SEC-07 and AC-02/03. Working tree based on `0ed9a32`, 20 November 2026. Migration 047 adds a distinct workspace audit delegation and a guarded projection of committed suspensions and reactivations. The administration panel shows the member, actor, change and timestamp in the user's timezone and filters by change type. The endpoint returns pages of up to 50 events newest first. Every request rechecks current membership, delegation and recent MFA, including when following a cursor. The runtime role reads events through the projection. Local audit grants apply only to synthetic workspace owners.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 42 scenarios passed. Covered independent writer and auditor grants, same-workspace and cross-workspace denial, filter and cursor validation, paging after a new event, missing or stale MFA, grant expiry and revocation, and denial of direct audit deletion. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed. The mobile panel displayed both changes with the actor and member, ordered them newest first and filtered the suspension. Accessibility and horizontal layout checks passed. |
| Build, contract, identity and recovery | Lint, source formatting, type checking, the optimized build and real Keycloak OIDC/TOTP passed. The OpenAPI contract parsed with its reference resolved. The cold restore preserved the audit entry and denied the same-workspace peer. A recovered session required fresh authentication before reading the entry. |

Invitation expiry, workspace security anomalies, retention policy and staging acceptance remain open. [Workspace Audit API v1](apps/api/contracts/workspace-audit.v1.yaml)

### Terminal workspace membership revocation

ADM-02, ADM-07, AUTH-08 and AC-04. Working tree based on `0ed9a32`, 20 November 2026. Migration 048 adds a terminal revocation timestamp and a separate audit event. The status command accepts revocation from an active or suspended membership with recent MFA, an explicit target grant and a matching revision. The directory counts and filters revoked memberships separately and the audit shows revocations with their actor and timestamp. Revocation removes access to the selected workspace and preserves the membership identity for resource references and history.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV, `pnpm test` | All 43 scenarios passed. Covered grant and workspace denial, missing MFA, stale revisions, duplicate submissions with one audit entry, terminal state under API and SQL reactivation attempts, directory counts, audit filtering, legacy database calls and denial of fresh search, note and download requests. The same session retained access to another workspace. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed. On mobile, cancelled the revocation confirmation, completed revocation, verified the terminal member state and filtered the corresponding entry in the audit. Accessibility checks passed. |
| Build, contracts, identity and recovery | Lint, source formatting, type checking, the optimized build and real Keycloak OIDC/TOTP passed. Both OpenAPI contracts parsed and resolved local references. The cold restore preserved the revoked state and its audit event and rejected reactivation after fresh authentication. |

Invitation handling, resource transfer and selective restoration against older snapshots remain open with staging acceptance. [Member Directory API v1.2](apps/api/contracts/member-directory.v1.yaml) · [Workspace Audit API v1.1](apps/api/contracts/workspace-audit.v1.yaml)

### Workspace invitations, profile appearance and project assignee filter

AUTH-02/06/08, ADM-01/02, TASK-03, AC-01 and AC-03/04. Working tree based on `0ed9a32`, 20 November 2026. Migration 049 adds a personal avatar palette and an Italian or English preference for the profile and dashboard header dates. Migration 050 adds workspace invitation grants, cancellable 24-hour links and activation with a matching verified OIDC email. The administration panel lists invitation status and pending totals. Acceptance consumes the link and creates the regular membership in one transaction. The project team panel filters previously authorized shared tasks by assignee or unassigned state.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime role, SeaweedFS and ClamAV | All 45 integration scenarios passed. Covered invitation validation, concurrent issuance, cancellation, expiry, issuer grant revocation and token-digest isolation, MFA, same- and cross-workspace authorization, and profile defaults, invalid values, parallel writes and legacy compatibility. |
| Keycloak 26.8.2, local TLS, `pnpm test:oidc` | A previously unprovisioned Forma identity joined the invited workspace with a matching verified IdP email. The flow rejected a mismatching email, an unverified email, callback replay and reuse of the accepted link. The new member had regular workspace access. |
| Focused Chromium | Project team filters exercised all, unassigned and named members. Roster removal reset the filter. Mobile layout and axe checks passed. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed. Checked assignee filtering and reset, issued and cancelled a link, opened the invitation entry page and checked fragment removal, and verified the English profile and avatar colour after reload. The suite included desktop and mobile accessibility checks. |
| Contracts, build and recovery | Lint, source formatting, type checking, the optimized build and the cold core and object restore regression passed. Both OpenAPI contracts parsed with their local references resolved. |

Automatic mail delivery, initial password and email verification acceptance in the deployed IdP, remaining dashboard localization and staging acceptance remain open. [Workspace Invitations API v1](apps/api/contracts/workspace-invitations.v1.yaml) · [Profile API v1](apps/api/contracts/profile.v1.yaml)

### Invitation email, member team filter and calendar participants

AUTH-02, ADM-01, CAL-02 and AC-01/04. Working tree based on `0ed9a32`, 20 November 2026. Migration 051 adds team options and filtering to the delegated membership directory. Workspace totals retain their original scope. Migration 053 adds optional transactional email for invitation links. A workspace-delegated SMTP worker revalidates queued invitations before sending, retries temporary failures and records delivery. The organizer can select active participants when creating a project event. The organizer always receives an invitation. Existing clients that omit the selection still invite the active roster.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime, SeaweedFS and ClamAV | All 47 integration tests passed. Covered combined member filters, 50-item pagination, unchanged workspace totals and cross-tenant and grant checks. Covered selected calendar recipients, restricted event reads and RSVP, rejection of invalid recipients and idempotent retries. |
| Real SMTP on loopback with synthetic addresses and a dedicated restricted PostgreSQL login | The worker delivered the exact issued link, retried a temporary SMTP failure without duplicate sends during concurrent worker runs, recorded a permanent failure and skipped cancelled, expired and issuer-revoked invitations. Jobs outside the worker's delegation were inaccessible. |
| Keycloak 26.8.2 with local TLS | Passed the verified-email invitation acceptance, credential actions, replay rejection and logout regression. |
| Focused Chromium on desktop and mobile | The directory filter combined team, status and name while preserving workspace counts. The calendar selector kept the organizer selected, cleared custom selection on scope change and persisted exactly the selected member and organizer. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed. Covered filtering the membership directory by a real team, creating a project event with the manual selector, the existing invitation link flow, responsive layouts and accessibility checks. |
| Build, contracts and recovery | The optimized build, lint, typecheck, changed-source formatting and OpenAPI local reference checks passed. The cold core and object restore regression passed. |

AC-01 still requires the deployed SMTP service and the IdP's initial password and email verification journey. The directory role filter and staging acceptance remain open. [Workspace Invitations API v1.1](apps/api/contracts/workspace-invitations.v1.yaml) · [Member Directory API v1.3](apps/api/contracts/member-directory.v1.yaml) · [Calendar Events API v1.1](apps/api/contracts/calendar-events.v1.yaml)

### Workspace role filtering, calendar publisher administration and initial enrolment

ADM-01/04, CAL-02, WS-05, AUTH-02 and AC-01/04. Working tree based on `0ed9a32`, 21 November 2026. Migration 054 adds explicit workspace-local Admin records and the directory role filter. The directory combines role with name, status and team and preserves workspace totals. Migration 055 adds scoped issuance and revocation of company calendar publisher grants. The operator needs a current per-target delegation, an enabled Calendar module and recent MFA. Each versioned change has an audit entry. The invitation page and email guide recipients who still need to configure their IdP account.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime, SeaweedFS and ClamAV | All 48 integration tests passed. The calendar test exercised cross-tenant and target denial, MFA, expiry, disabled modules, a concurrent retry, conflict handling and publication followed by revocation. The published event remained readable. Further creation, editing and cancellation were denied. Audit entries matched the committed changes. |
| Focused PostgreSQL and desktop/mobile Chromium directory test | The same identity could be Admin in one workspace and User in another. Narrow delegations did not confer the Admin classification. An explicit Admin target was protected from delegated lifecycle edits. Role combined with team, status, name and pagination. The scoped projection and UI retained workspace counts. |
| Focused Chromium calendar panel at 390 px | An operator granted and revoked publication for the delegated member. The confirmation and status feedback were visible. The panel fit the viewport and the publication tab was absent in the second workspace without a delegation. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed, including local role filters, calendar publication grant and revocation, membership revocation, invitation instructions, responsive layouts and automated accessibility checks. |
| Real Keycloak 26.8.2 with TLS and loopback SMTP | A synthetic provider account with no password received the Keycloak required-action email, verified the address and set its first password. Direct Forma sign-in failed before membership. The separately delivered Forma invitation then granted ordinary access to the invited workspace. An unverified or mismatched email and a repeated invitation or callback were rejected. The provider administration client was separate from Forma's sign-in client. |
| Build, contracts and recovery | Lint, type checking, changed-source formatting, the optimized build and both OpenAPI reference checks passed. The cold core and object restore regression passed. |

Both email paths and the deployed MFA mapping still require staging acceptance. The migration owner provisions explicit Admin classifications and publisher-management delegations. Operators can then grant and revoke the publication capability for their assigned targets in the panel. [Member Directory API v1.4](apps/api/contracts/member-directory.v1.yaml) · [Calendar Publisher Administration API v1](apps/api/contracts/calendar-publisher-administration.v1.yaml) · [Keycloak onboarding instructions](README.md#deployment-boundary)

### Membership indicators, storage quota administration and password recovery

AUTH-03, ADM-05/06, WS-05, DASH-03, §5.12 P0 and AC-01/04. Working tree based on `0ed9a32`, 21 November 2026. Migration 056 adds scoped workspace metrics for memberships and pending invitations. The cards open the authorized directory or invitation panel. Migration 057 adds delegated quota changes with recent MFA, a configured ceiling, optimistic revisions and transactional audit. The quota floor includes charged uploads, reservations and trash. Migration 058 identifies Keycloak recovery flows separately from sign-in. The recovery return consumes its state and navigates to Forma. Normal OIDC sign-in issues a session.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime, SeaweedFS and ClamAV | All 49 integration tests passed. Membership and invitation indicators used their respective grants. Pending invitation counts excluded unavailable invitations and were omitted after MFA expiry. The quota test covered a second workspace, usage-only recipients, invalid or stale MFA, grant expiry, delegation ceilings, concurrent reservations, lower limits, retries and audit consistency. |
| Keycloak 26.8.2 with TLS and loopback SMTP | The provider gave the same acknowledgement for known and unknown identifiers and sent mail only for the eligible synthetic account. Recovery preserved the existing membership and required a new normal sign-in. The previous password, consumed reset link and expired reset link were rejected. Initial enrolment and invitation acceptance continued to pass. |
| Full and focused Chromium | The full suite passed with object storage enabled. The new checks covered opening the active, suspended and invitation views from the overview and saving and reopening a quota from the mobile file library. The focused metrics test verified the invitation count following issuance. Responsive and automated accessibility checks passed. |
| Build, contracts and recovery | Lint, typecheck, changed-source formatting, optimized build, OpenAPI reference checks and cold core and object restore passed. |

Staging still needs the deployed Keycloak recovery address, mail and MFA policies. Revocation of existing Forma sessions in response to provider-side reset remains part of the back-channel integration. [Account Credential Actions API v1.1](apps/api/contracts/account-credentials.v1.yaml) · [Dashboard Metrics API v1.1](apps/api/contracts/dashboard-metrics.v1.yaml) · [Storage API v1.2](apps/api/contracts/storage.v1.yaml)

### Provider session revocation, module settings and notification preferences

AUTH-05/06, WS-05, ADM-06, §5.10 P0 and AC-01/04. Working tree based on `0ed9a32`, 21 November 2026. Migration 059 binds new Forma sessions to the upstream session when Keycloak back-channel logout is enabled. Signed logout requests end the matching issuer, subject and provider session. Migration 060 adds audited Calendar and Notes enablement for individually delegated workspace operators with recent MFA. Migration 061 adds independent personal preferences for Calendar notifications and assignment notices. Both sources default to enabled and preserve acknowledgement history.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime, SeaweedFS and ClamAV | All 51 integration tests passed. Module checks exercised a same-workspace peer, a second workspace, missing MFA, expired delegation, concurrent retries and append-only revisioned audit. Calendar detail and Notes detail/search respected disablement and existing resources were available after re-enabling. Preference checks exercised scoped lists, cursors and acknowledgement, older profile payloads, independent sources and the original task and event access paths. |
| Real Keycloak 26.8.2 with TLS and loopback SMTP | Password recovery with the provider's option to sign out other sessions sent a genuine signed callback. Forma rejected the prior session, preserved another user's session and recorded one security event. A valid duplicate preserved the new session, a modified signature failed, and a request from an unrelated browser origin was rejected. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The complete suite passed. It exercised mobile Notes module disablement and re-enablement and saved both notification preferences through the personal profile. The settings persisted after reload and language switch. Responsive and automated accessibility checks passed. |
| Build, contracts and recovery | Lint, typecheck, changed-source formatting, the optimized build, frozen dependency install, OpenAPI local reference checks and the cold core and object restore passed. |

The deployed Keycloak client and its logout delivery require staging qualification. Forma sessions receive a provider binding at sign-in once the feature is enabled. Forma-initiated upstream SSO logout remains open. [Account Credential Actions API v1.2](apps/api/contracts/account-credentials.v1.yaml) · [Workspace Module Administration API](apps/api/contracts/workspace-module-administration.v1.yaml) · [Profile API v1.1](apps/api/contracts/profile.v1.yaml)

### Browser logout, workspace timezone and authentication issuance limits

AUTH-05/07, SEC-01, WS-05 and AC-01/04. Working tree based on `0ed9a32`, 21 November 2026. Forma's **Esci** action can initiate Keycloak browser logout after invalidating the local session and pending sign-in. Migration 063 adds delegated workspace timezones and an append-only change audit. The configured zone pre-fills the source timezone for new timed company events. Migration 064 adds optional shared authentication issuance limits keyed by an address verified by the trusted gateway.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime, SeaweedFS and ClamAV | All 53 integration tests passed. Timezone checks covered tenant isolation, UTC defaults, IANA validation, MFA, delegation expiry, concurrency and audit. Existing timed events retained their stored source and the viewer's profile-based display. |
| Two API processes with real PostgreSQL and disposable TLS OIDC discovery | Each enabled flow enforced the same limit across instances. Covered the trusted-header boundary, independent sources, canonical IP forms, expiry, restricted counter access and HTTP 429 with `Retry-After`. |
| Keycloak 26.8.2 with TLS and loopback SMTP | Forma ended the local session and pending sign-in before redirecting. Keycloak requested confirmation, terminated the SSO session, returned to the registered URL and then prompted for credentials on a new sign-in. The other identity's session remained available. Recovery, back-channel revocation and existing client logout also passed. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The full suite passed. The workspace timezone saved on mobile and pre-filled the source for a timed company event. Switching to a project used the profile timezone. Forma's signed-out screen persisted across reload. Responsive and automated accessibility checks passed. |
| Build, contracts and recovery | Lint, typecheck, the optimized build, OpenAPI local reference checks and cold core and object restore passed. |

Staging qualification still covers the Keycloak logout settings, the trusted gateway header and the provider's credential and abuse policies. [Account Credential Actions API v1.3](apps/api/contracts/account-credentials.v1.yaml) · [Workspace Timezone API](apps/api/contracts/workspace-timezone-administration.v1.yaml)

### Personal expense drafts, workspace settings audit and bulk session revocation

FIN-01 and the personal draft portion of FIN-04, ADM-07, AUTH-05/08. Working tree based on `0ed9a32`, 21 November 2026. Migration 065 adds private drafts in workspaces with Finance enabled. The local Studio Atlas fixture enables the module. Drafts use free-text categories, exact decimal amounts and currency-specific precision, with an API limit of 18 integer digits. Migration 066 adds finite, independent delegations to read module, calendar publisher, storage quota and timezone history. The Security Center can revoke the account's other active Forma sessions after confirming recent authentication.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, PostgreSQL 18.6 restricted runtime, SeaweedFS and ClamAV | All 56 integration tests passed. Draft checks covered retry and revision races, separate totals across currencies, a second tenant, privileged peers, membership revocation and disabled-module reads. Settings audit checks covered all four ledgers, delegation and MFA expiry, raw ledger access and pagination across equal timestamps. Concurrent bulk session revocations preserved the winning session, rejected a stale caller, left an unrelated account active and wrote one event. |
| Keycloak 26.8.2 with TLS and loopback SMTP | The complete IdP suite passed. A stale Forma session required a new sign-in, the bound callback rotated only the initiating session, and the bulk command ended the other app session while preserving the new one. Provider recovery, back-channel logout and existing credential actions also passed. |
| Chromium, `TEST_ATTACHMENTS=1 pnpm test:browser` | The complete browser suite passed. The mobile checks created and edited draft expenses, verified EUR and USD totals and filtering, switched settings audit sources and completed remote revocation after fresh authentication. Automated accessibility checks passed. |
| Build, contracts and recovery | Lint, typecheck, changed-source formatting, the optimized build and local OpenAPI reference checks passed. Cold restore of the synthetic core and object fixtures passed, including isolated tenant access and invalidated sessions. |

DEC-10 still gates receipt policy, cost centers, submission, approval and reimbursements. Administrative expense reporting and the remaining ADM-07 security anomalies are pending. Staging must validate the deployed Keycloak realm, the audit reader grants and the production Finance enablement policy. [Expenses API](apps/api/contracts/expenses.v1.yaml) · [Workspace Settings Audit API](apps/api/contracts/workspace-settings-audit.v1.yaml) · [Account Credential Actions API v1.4](apps/api/contracts/account-credentials.v1.yaml)

### Core design system and interface redesign

SRS §4.1–4.2, NFR-04/07/08 and the Phase 1 responsive shell. Working tree based on `161e43a`, 21 November 2026. [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) replaces the single stylesheet with layered tokens, element defaults, components, shell, feature arrangements and utilities in `apps/web/app/styles/`. The interface uses neutral surfaces with one blue accent. Violet remains only as a user-selected project and avatar colour. Both themes passed contrast checks for every text and fill pair. The theme now applies before first paint and switches without colour transitions.

The overview groups its indicators for projects and tasks, and for the workspace. The agenda shows the month grid beside the selected day from 1200px. Dialogs have a wide variant and open as bottom sheets on phones. Irreversible confirmations use the danger button. A skip link leads to the main content. The search dialog now focuses its field when it opens. API contracts, data, permissions and accessible names are unchanged.

| Local environment and checks | Evidence |
|---|---|
| macOS arm64, Node 22.23.5, `pnpm dev` with object storage | `TEST_ATTACHMENTS=1 pnpm test:browser` passed in Chromium. The run included the axe WCAG 2.2 AA checks in both themes and the 390px overflow checks. Earlier runs exposed two defects that are now fixed. Opacity entrance animations and colour transitions during a theme switch both reduced measured contrast. |
| Playwright CLI visual review | Pages reviewed at 1440, 1024, 768 and 390px: overview, projects, task list, table and Kanban, agenda, notes, files and expenses. Dark-theme views and the mobile drawer were also checked. Dialogs reviewed: administration, task, project, team, profile, security, search, notifications, event, expense, folder and note. Keyboard focus and the skip link were exercised. |
| Build and static checks | Lint, typecheck, Prettier on the changed files and the optimized build passed. The chart palette passed the CVD, normal-vision and contrast validator in both themes. |

The isolated design changes on top of `161e43a` passed lint, typecheck, interface formatting, the optimized build, 56 integration tests, and the Chromium browser suite with axe checks. The isolated run used macOS arm64 and embedded PostgreSQL, with the optional object storage fixtures disabled. Playwright CLI verified both themes on the Overview and Agenda at 1440, 1024, 768 and 390px, including horizontal overflow, the Agenda layout, the skip link and search focus.

Manual screen-reader review and Firefox, Edge and Safari qualification remain open. The Owner still needs to decide whether to keep the dependency-free CSS design system or adopt the Tailwind CSS and shadcn/ui stack proposed in the SRS technology table.
