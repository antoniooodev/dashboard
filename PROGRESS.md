# Implementation and approval register

**Baseline** — 18 November 2026. SRS v1.0. Current state is **dashboard implementation in progress**. Verified full SRS modules: **0**.

## Phase status

| Phase | Status | Evidence or outstanding gate |
|---|---|---|
| 0 · Discovery | Dashboard work authorized | [Architecture and decision register](ARCHITECTURE.md), [scope reconciliation and acceptance plan](PLANS.md), [development rules](AGENTS.md). Workload, staffing and policy inputs pending. |
| 1 · Foundation | In progress | Local Git initialized on `main`. Private GitHub repository created at [antoniooodev/dashboard](https://github.com/antoniooodev/dashboard). Restricted PostgreSQL runtime, session checks and responsive shell implemented. Real Keycloak OIDC and enrolled TOTP verified locally. Privileged-role enforcement, invitations and recovery pending. |
| 2 · Productivity | Initial dashboard slice | Overview, shared projects, personal tasks with private notes, scoped search and a monthly deadline calendar implemented. Full module gates remain open. |
| 3 · Management | Not started | Finance rules, scoped administration and restore evidence pending. |
| 4 · Meetings | Not started | Capacity, revocation and media integration decisions pending. |
| 5 · Personal Vault | Not started | Engine evaluation, offboarding policy and independent security gates pending. |
| 6 · MVP release | Not started | Depends on verified P0 scope and operational readiness. |
| 7 · P1 extensions | Not started | Requires individual scope and acceptance evidence. |
| 8 · P2 extensions | Not started | Requires separate approval for each funded extension. |

## Approval record

DEC-01 through DEC-12 are **proposed**. The decision table in ARCHITECTURE.md specifies the recommended options, affected work and reviewers. Record explicit Owner approval of the architecture here before starting implementation. Distinguish conditional approval from a deferred decision. Keep a successor entry for each revised decision.

| Decision or change | Disposition | Approver / date | Conditions and affected phase |
|---|---|---|---|
| Dashboard implementation using the proposed web/API/database boundaries | Authorized to proceed | Owner request, 2026-11-18 | Start the dashboard slice. Production release, specialist modules, providers, budgets and policies remain subject to their individual decisions. |
| Interface name (SRS §1, working title) | Forma approved | Owner, 2026-11-18 | Use Forma for the dashboard and its interface documentation. The SRS working title remains traceable. |
| Project roster and shared assignments (PROJ-02, TASK-01/04) | Approved | Owner, 2026-11-18 | Lead and explicit delegates manage roster and reassignment. Only the lead can manage delegation. Task sharing is explicit and personal notepads retain separate authorship. |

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
