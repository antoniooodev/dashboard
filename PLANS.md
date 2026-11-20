# Delivery plan and acceptance gates

**Status** — P0 delivery sequence approved by the Owner on 19 November 2026. Use the [SRS](specifica_dashboard_gestionale.md) for requirement wording, the [architecture](ARCHITECTURE.md) for boundaries and decisions, and the [progress register](PROGRESS.md) for results. All test descriptions below are planned checks. Dates and costs depend on DEC-02 and DEC-12.

## Scope reconciliation

| SRS references | Issue or missing input | Proposed resolution for approval |
|---|---|---|
| §2.2, §5.8, §7 | FILE-04 and ADM-05 need quotas and usage in P0. WS-08 groups quotas with P1 limits and consolidation. | Deliver reservation, enforcement, usage, thresholds and authorized admin trend in P0. Advanced limits and holding-wide reporting enter P1. |
| §2.2, §8, §14, AC-21 | WS-09/OWN-08 schedule selective restore in P1. Core recovery and the management gate already depend on it. | Rehearse an operator-run selective restore before MVP. Deliver user-facing export/restore approval workflows in P1. |
| §3, §5.10, §9 | P0 invites, verification and reset require delivery. General email notifications are P1. Account and membership have different suspension authority. | Fund transactional identity mail in P0, with a local mail sink and disposable identities in development. Keep work notifications in-app. Test revoking one of two memberships separately from global account recovery. |
| §2, §3, §6 | Module switches are tenant-local. A personal vault belongs to the global identity. Guest entitlement and last-membership loss are unresolved. | One vault per eligible internal identity. Local disablement removes the entry point there. Derive eligibility and offboarding from an approved global rule before releasing the vault. |
| §3.4, §5.6, §5.8, AC-04, AC-23 | Previously issued download URLs, refreshed media tokens, open streams and offline clients have different revocation behavior. | Deny new requests after revocation commits. Proxy protected downloads, remove live subscriptions/participants, measure delivery cut-off and attempted reconnect with previously issued grants. Before rollout agree maximum residual time separately per channel. Stored copies require a separate endpoint policy. |
| §5.1, §5.5, §9, §16 | Phase 2 dashboard/project links depend on Finance and Meetings in phases 3/4. FIN-02 needs a cost-center reference before advanced FIN-05. | Build projections incrementally over real modules, expose actions when enabled and re-test cross-module flows at phase 6. Support a minimal approved cost-center reference in P0. |
| §3.2–3.4, §7–8 | Delegated expense approval and role management are P0, custom roles/Manager/Super Admin are P1. Owner succession, data transfer and exceptional access need explicit actors. | Grant narrow scoped capabilities to existing roles in P0. Product signs the action × resource × scope matrix, including dual control and exceptional access rules, before privilege tests. |
| §5.9–5.14, §13 | Some requirements have no stable ID. “SEC” also names both the Security Center UI and cross-cutting security controls. | Trace prose features by section, name and priority. Reserve SEC-01 through SEC-14 for §13.1. Track the Security Center under §5.13. |
| §6.4, §6.9, §16 | A conceptual vault format does not establish a reviewed protocol. The source permits an early core release while calling the vault fundamental. | Require engine selection, threat model and independent review. Label any delivery missing a promised P0 module a partial release and list its limitations. |
| §13–17 | Load profile, target browsers/devices, approved processors, retention periods, service budgets, SLO measurement windows, incident owners and restore authority are missing. | Assign DEC-02/03/11/12. Include locale/currency, accessibility and low-end vault device in the test matrix. Obtain sign-off before treating targets as commitments. |

## Delivery sequence

Phase 0 ends with a recorded decision. Phase 1 establishes trusted identity, tenancy and contracts. Phase 2 supplies the shared file, calendar and notification interfaces. Phase 3 consumes files and delegation for expenses. Phase 4 uses calendar and identity for media. Phase 5 uses global identity and an independently approved vault engine. Media and vault qualification can overlap other work once their prerequisites are accepted. Phases 1–5 converge at the full P0 release gate.

### Phase 0 — Discovery and approval

- Review SRS §§1–18, record contradictions, scope, dependency evidence, trust boundaries, proposed repository and approval owners. Confirm data ownership, offboarding and role assumptions with the Owner. List the workload, accessible page flows and threat scenarios to evaluate.
- **Acceptance:** source IDs, phase priorities and AC scenarios are traceable. Each open decision has a decision point. Owner explicitly approves the architectural baseline and initial scope, with a record of any conditions. A pending decision remains visible.
- **Checks:** inspect the source headings and endpoints, compare all DEC and AC identifiers with the plan, verify relative links and confirm the planning files contain no credentials. Executable prototypes and benchmarks from §16 are deferred until after authorization and before adopting the corresponding technology.

### Phase 1 — Foundation

- **Scope:** WS-01–05, AUTH-01–08, §5.13 P0, foundation for ADM-01–03 and OWN-01–03. Establish Git, frozen dependency set, CI, versioned migrations and dev/staging/prod separation. Confirm roles from §3.3 and test support for privileged MFA, session inventory, password blocklist and verified recovery. Build basic consoles, workspace switcher and accessible responsive shell with both themes.
- **Sequence:** qualify the pinned stack and IdP with synthetic identities. Implement the global account, holdings, workspace state machine and local membership. Add tenant-aware persistence and policy evaluation, then scoped invites, revoke/step-up, module configuration, outbox, audit and secure shell. Stage reviewed bootstrap and last-Owner recovery procedures.
- **Acceptance:** AC-01, AC-02 and the identity portion of AC-04 pass against the real IdP. Reusing an invitation fails. Suspending membership A preserves membership B. Unknown/inactive context returns zero tenant data. Concurrent reassignment cannot remove the last Owner. Audit omits secrets. Development cannot reach production data or identities.
- **Tests:** unit role/action/state matrix, integration with PostgreSQL runtime role, reuse a connection after commit/rollback across A/B, deny cross-tenant child writes, exercise step-up, expiry, reset, concurrent invitation acceptance and old session revocation. E2E invite → login → workspace switch → suspend, keyboard navigation and mobile/desktop light/dark views. Attach CI install/build and migration rehearsal.

### Phase 2 — Productivity

- **Scope:** DASH-01–03, NOTE-01–05, CAL-01–04, TASK-01–05, PROJ-01–04, FILE-01–05, §5.10 Notifications, §5.11 Search and base §5.12 Analytics. Finish Finance and Meetings links in their owning phases.
- **Sequence:** project/team grants → private file pipeline → page and task revisions → calendar, reminders and links → authorized search, KPIs, quick actions and dashboard. Define progress metric and freshness alongside the widget. Apply per-object grants to derived results and any notification links.
- **Acceptance:** AC-03, AC-05, AC-10 and AC-23 pass on delivered surfaces. A second tenant and an unshared peer cannot infer a private item through lists, titles, counts, suggestions or attachments. An expired permission cannot deliver new private events past the approved bound. Two simultaneous edits preserve both users' work or report a recoverable conflict. Quarantined bytes are unavailable.
- **Tests:** complete synthetic project → note → assignment → reminder → search → authorized download in Playwright. Exercise block editing/export, page cycles, agenda/list/Kanban, all-day dates and IANA timezones. Integration tests cover quota races, scanner unavailable, duplicate delivery, failed upload, ACL removal between enqueue and delivery, trash restoration and SSR/cache reuse by another user.

#### Next dashboard increments after the personal task board

1. **Project collaboration boundary (WS-03/04, PROJ-02, AUTH-02).** Apply the approved lead and explicitly delegated manager policy. Verify project grants and revocation rules. Exercise two workspaces and differently privileged members, including revocation during an active session.
2. **Assignment, history and in-app delivery (TASK-01/04, §5.10).** Implement versioned reassignment with an activity record and a transactional notification. Verify simultaneous reassignments, retry deduplication, recipient visibility and removal of access. Preserve independent permissions for private task notes.
3. **Calendar views and shared events (CAL-01–04).** Extend personal deadlines to day and week views. Reuse project grants for events, invitations and RSVP. Check all-day boundaries, daylight-saving transitions and revocation before delivering event details.

The first shared-calendar increment delivers single-day project events, roster invitations, personal RSVP and pending-invitation links. The subsequent delivery adds descriptions, versioned edits, cancellation, date reconfirmation and individually acknowledged participant updates. Timed events now retain the source IANA zone and project the interval into each participant’s profile timezone. The dashboard now delivers timed reminders and a shared inbox for calendar notices, task assignments and open deadlines from their due date. The inbox also exposes identity-scoped account security notices. The verification register records exercised access, retry, revocation and read-state scenarios. Approval notices depend on the Finance workflow in Phase 3.

Task links use the Notes, Calendar and Storage read policies under TASK-05 and CAL-04. Project navigation uses the task's existing project reference. Meeting references enter with Phase 4.

The Owner approved the project lead and explicitly delegated manager policy on 18 November 2026 (PROJ-02, TASK-01/04, AC-03/04). Only the lead grants or revokes delegation. Existing personal tasks remain private unless their owner explicitly shares them through the task sharing endpoint.

| Operation | Scope and acceptance check |
|---|---|
| Add or remove a project member | The project lead manages active members of the same workspace. For delegated management, check the explicit per-project grant on every request. Reject foreign users, inactive memberships and stale grants. |
| Reassign a shared task | An authorized project manager selects an active member of that project. In one transaction check the expected version, update the assignment, append the assignment event that supplies history and the recipient’s in-app notification. Reject concurrent stale updates. |
| Read a reassigned task | Reevaluate each caller's active membership and explicit task or project permission. Previous assignment alone gives no continuing access. Recheck on searches, calendars, notification delivery and history reads. |
| Read personal notes | Preserve the original author's private content across task sharing and reassignment. Backfill and test note ownership separately before enabling the first shared write. |
| RSVP or read a project event | Calendar checks the current event visibility and invitation. A project or meeting link alone gives no access to personal notes or meeting admission. |

### Phase 3 — Management and recovery

- **Scope:** FIN-01–04, ADM-01–08, OWN-01–05, P0 §5.12 Analytics, project expense aggregation, operator-run tenant restore. Complete account and workspace administration, team assignment, storage usage, backup status and workspace/global audit.
- **Sequence:** approve finance and retention policies → enact scoped roles and lifecycle commands → implement expense revision, evidence and decision → expose authorized reports → complete suspension, offboarding and restore drills. Keep restore credentials outside the Owner UI.
- **Acceptance:** AC-09, AC-21 and AC-24 pass. Duplicate submissions and simultaneous decisions yield one valid transition. The requester cannot approve their own expense even with a delegated role. Approved amounts retain history. Restore only A, reconcile current grants and deletion holds before exposure, leave B intact. Restored data cannot reinstate a revoked membership or stale link.
- **Tests:** use exact amounts and two currencies, receipt ACL and revision tests, invited/active/suspended counts, two-tenant Admin/Owner visibility and last-Owner concurrency. Restore DB and matching objects in isolation, compare manifest/checksums and unaffected-tenant digests, verify ACLs with real identities. Capture RPO/RTO timestamps.

### Phase 4 — Meetings

- **Scope:** MEET-01–05 and meeting references in CAL-04, DASH-01/02, PROJ-03 and TASK-05. Requires accepted media network design, membership checks, calendar and notification contracts.
- **Sequence:** schedule/update/cancel and deduplicate events → verify invite and host authority → mint room-scoped short-lived grants → admit/remove participants → run TURN, screen share, reconnect and load trials. Record the provider's actual reconnect and token refresh behavior.
- **Acceptance:** AC-06 and AC-07 pass with two clients and live media. One meeting maps to one calendar source, RSVP and reminder. An uninvited user gets no grant. A removed participant fails readmission within the approved bound, including when reusing a refreshed token. Recordings are disabled.
- **Tests:** two authorized clients plus one outsider, real SFU, UDP and TURN/TLS fallback, camera/mic selection, screen sharing, loss/rejoin and host termination. Measure join latency, packet loss, bandwidth and reconnect under the DEC-02 rooms/participants load. Failure blocks this stream.

### Phase 5 — Personal Vault

- **Scope:** VAULT-01–10 (P0*), SRS §§6.3–6.9 and §12.3. Dependencies are an approved engine/license, trust model, eligibility, independent review allocation and account lifecycle. Real credentials are excluded from development and testing.
- **Sequence:** validate client origin, signed/reviewed delivery, vault-only session and owner mapping → qualify engine and format → implement locked UI, local generation/search/reveal, encrypted revisions, sync/export → rehearse rotation, device loss, compromise, offboarding and destructive reset. Keep infrastructure secrets in system secret management.
- **Acceptance and tests:** AC-12 verifies a synthetic canary survives a client round trip while network, database, logs, backup and browser persistence contain no plaintext. AC-13 and AC-14 cover privileged access and login reset. AC-15 rejects wrong secrets and corrupted records without data loss. AC-16 recovers with the user key. AC-17 documents irrecoverability with both factors lost. AC-18 covers lock, logout and device revocation. AC-19 preserves conflicting encrypted revisions. AC-20 excludes vault content from search, notifications, telemetry and future AI. AC-22 restores an authenticated encrypted export on a clean client.
- Run provider test vectors, device KDF benchmarks, envelope substitution/rollback handling, rotation and recovery rehearsals. Document metadata leakage, active client replacement and limits of browser memory clearing. **Exit requires** approved threat model, protocol review, independent penetration test, remediation of all high/critical findings, user instructions and incident playbook (§6.9).

### Phase 6 — Controlled MVP release

- **Scope:** integrate all P0 and P0* modules, rehearse onboarding, workspace switch, project links, expense approvals and offboarding end to end. Collect every applicable §15 gate and evidence for SEC-01 through SEC-14 and NFR-01 through NFR-12.
- **Acceptance:** all P0 requirements meet §15.3. No unresolved high/critical vulnerabilities in released components. Privacy and release owners approve; support, monitoring, alerts, tested backups, incident/rollback procedures and user training are available. List outstanding P1/P2 work separately.
- **Tests:** full regression against isolated staging, synthetic reference load and failure/recovery exercises. Record a monthly core availability SLI against proposed 99.9%, distinguish pre-release failover evidence from the later observation window. Proposed targets are CRUD p95 ≤500 ms, search p95 ≤1.5 s and UI LCP p75 ≤2.5 s under agreed conditions. Restore core and encrypted vault persistence with RPO ≤1 h and RTO ≤4 h. Measure core, media and vault separately.
- Verify WCAG 2.2 AA goals with automated checks plus keyboard and screen-reader journeys in both themes, mobile and desktop. Test agreed Chrome, Firefox, Edge and actual Safari versions, Italian/English formats, exact currency and timezones. Exercise independent API/worker scale-out, versioned API/export portability, immutable promotion, alert delivery and rollback-compatible migration. Attach workload, sample sizes, measurements and defects.

### Phase 7 — P1 extensions

- **Scope:** WS-06–09, AUTH-09–10, DASH-04–05, NOTE-06–07, CAL-05–07, TASK-06–08, PROJ-05–06, MEET-06–09, FIN-05–07, FILE-06–07, VAULT-11–14, ADM-09, OWN-06–09 and P1 prose requirements in §§5.9–5.13. Introduce Manager, Guest, scoped Super Admin and service identities.
- **Sequence:** scoped delegation and consent → configuration-only templates, white label, restore console and approved consolidated reports → resource-scoped collaboration, chat, file versions, recurring events and calendar integrations → authorized finance/media/vault extensions. Release each capability independently.
- **Acceptance and tests:** AC-08 verifies a recurring series across DST with an edited exception. AC-11 compares cloned configuration against an allowlist and verifies unique IDs, empty memberships, no secrets or operational content. Re-run AC-21 and AC-23 under new roles. Test Guest expiry, service credential rotation, collaborative edits with mid-session revocation, per-workspace OAuth disconnect, failed sync redelivery, custom-domain isolation and finance export scopes. Recording requires visible indication and verified retention, E2EE requires an approved key and endpoint model. Test vault import and security analysis locally with synthetic records and inspect outbound traffic.

### Phase 8 — P2 extensions

- **Scope:** NOTE-08, MEET-10, FIN-08, VAULT-15–17, advanced messaging, search, analytics and future modules in §§5.9–5.14. Includes HR, CRM, automations, AI, integrations, advanced branding and a separately governed Corporate Vault.
- **Acceptance:** each funded module has an approved owner, purpose, data classes, threat model, contract, retention and numerical load target where applicable. Activation or deactivation preserves unrelated data and enforcement. Apply §15.3 before promoting each module.
- **Tests:** satisfy module-specific scenarios before release. Examples include idempotent automation retries, tenant-limited connector revocation, authorized AI retrieval with a negative personal-vault canary, origin-bound autofill and corporate collection revocation/rotation. Test financial import deduplication, HR document ACLs and file retention under deactivation. Payment/identity-document storage requires separate review. Archived or unfunded capabilities remain proposed.

## Evidence required for each delivery

The module owner maps SRS IDs or source sections to a versioned test and expected outcome. CI records the revision, environment, dependency versions, fixture scope and result. Include positive, same-tenant denial and cross-tenant denial cases at normal API/UI entry points. Use genuine staging integrations for acceptance and synthetic data throughout non-production.

Security review covers input validation, sensitive-data redaction, session handling and authorization, including retries and stale projections. CI runs unit/integration/contract/E2E suites, lint, types, builds, secret and dependency scanning, SAST, controlled DAST on staging, SBOM and container review. Operations reviews migrations, rollback, recovery and alerting. Product reviews accessible behavior and source requirement coverage. Track exceptions as open items with owners. Only successful applicable checks and reviewed evidence can move a requirement to verified.

## Cross-cutting verification matrix

| Source controls | First evidence due | Acceptance evidence |
|---|---|---|
| SEC-01–02 | Phase 1 | IdP password policy and adaptive hash configuration reviewed, blocked synthetic credentials rejected, throttling observed, no password verifier in core tables. |
| SEC-03–04 | Phases 1–2 | TLS, private storage, KMS and encrypted backup configuration inspected. Isolation suite checks each read/write/derived path across tenants and within one tenant. |
| SEC-05–06 | Phase 1 onward | Input, upload and browser protection tests at relevant endpoints. Verify CSRF controls, safe rendering, cookie attributes, session rotation and revocation. |
| SEC-07–08 | Phase 1 onward | Runtime roles cannot change audit history. CI produces scan reports and SBOM for the exact artifact under review. |
| SEC-09–10 | Phases 1, 3 and 5 | Rehearse scoped and global restore, test stale privileges and verify privileged actions require fresh MFA. |
| SEC-11–14 | Every affected phase | Inspect environment and key access, threat model with ASVS assurance level agreed by Security, redaction tests with synthetic markers across logs, traces, errors and support records. |
| NFR-01–04 | Phases 2 and 6 | Publish core availability definition and dashboards. Record p95 CRUD/search and p75 LCP against an approved workload, client profile and sample window. |
| NFR-05–06 | Phases 3–6 | Timestamp recovery drills and verify data completeness. Record join, loss and reconnect measurements under the approved media load and network profiles. |
| NFR-07–08 | Phase 1 onward | Record WCAG review, keyboard and screen-reader results for each theme, supported browser/version and mobile breakpoints. |
| NFR-09–12 | Phases 2 and 6 | Scale workers/API independently under isolation tests. Review contracts, migration rehearsals and runbooks. Import a documented export into a clean environment and verify Italian/English currency, dates and timezone boundaries. |
