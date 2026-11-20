# Implementation and approval register

**Baseline** — 18 November 2026. SRS v1.0. Current state is **dashboard implementation in progress**. Verified full SRS modules: **0**.

## Phase status

| Phase | Status | Evidence or outstanding gate |
|---|---|---|
| 0 · Discovery | Full P0 architecture and sequence approved | [Architecture and decision register](ARCHITECTURE.md), [scope reconciliation and acceptance plan](PLANS.md), [development rules](AGENTS.md). Workload, staffing and policy inputs pending. |
| 1 · Foundation | In progress | Local Git initialized on `main`. Private GitHub repository created at [antoniooodev/dashboard](https://github.com/antoniooodev/dashboard). Restricted PostgreSQL runtime, session checks and responsive shell implemented. Real Keycloak OIDC and enrolled TOTP verified locally. Privileged-role enforcement, invitations and recovery pending. |
| 2 · Productivity | In progress | Overview, project teams, personal tasks, versioned private note pages, scoped search, project events and calendar notifications have local evidence. Structured page editing has local evidence. Shared note ACLs, attachments, files and full module gates remain open. |
| 3 · Management | Recovery rehearsal started | A cold core restore passed locally on synthetic data. Selective online recovery, Finance and scoped administration remain open. |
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
| 2026-11-18 | Discovery input | SRS v1.0, sections 1–18. SHA-256 `13c3b630955a6a3a44f40315e6c735d586574468e5fc651ce79ad8c8cf73b825`. | Source reviewed. Existing AGENTS.md extended. Workspace inspection found no application code or local Git repository. |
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
