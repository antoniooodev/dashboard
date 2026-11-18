# Repository Guidelines

## Engineering Principles

- Follow KISS, DRY and YAGNI principles pragmatically.
- Prefer simple, readable, maintainable and testable solutions.
- Avoid unnecessary abstractions, dependencies and complexity.
- Preserve existing functionality and public interfaces.
- Follow established project conventions.

## Language and Documentation

- Write all code identifiers, comments, docstrings, technical documentation and commit messages in English.
- Use descriptive and consistent naming.
- Keep comments concise, accurate and professional.
- Explain intent, constraints and non-obvious decisions.
- Remove redundant, misleading and outdated comments.
- Avoid conversational language and AI-generated commentary in source files.

## Repository Hygiene

- Maintain a clean, logical and consistent directory structure.
- Identify unused files, imports, dependencies and dead code.
- Consolidate duplicated logic where justified.
- Verify references and runtime usage before deleting files.
- Keep generated artifacts, temporary files and secrets out of version control.
- Preserve unrelated user changes.
- Do not modify installed skills or their lockfiles unless explicitly requested.

## Skills and Plugins

- Use `safe-refactor` for behavior-preserving refactoring and code cleanup.
- Use `playwright` for browser automation and web application testing.
- Use `find-skills` when additional specialized capabilities are needed.
- Use GitHub, Codex Security and Superpowers when installed and relevant.
- Inspect third-party skills before installing or executing them.
- Avoid overlapping or unnecessary skill usage.

## Development Workflow

- Inspect the repository before making changes.
- Identify existing architecture, dependencies and conventions.
- Plan non-trivial changes before implementation.
- Make focused, incremental and independently verifiable changes.
- Investigate root causes rather than applying superficial fixes.

## Testing and Validation

- Run relevant tests, linting, formatting and type checks.
- Add regression tests when fixing bugs, where practical.
- Validate affected functionality after changes.
- Report failed checks and unresolved limitations.
- Never claim successful validation without execution evidence.

## Git and GitHub

- Inspect repository status and diffs before committing.
- Use concise, imperative commit messages in English.
- Keep commits atomic and focused.
- Write clear pull request descriptions with validation results.
- Never commit credentials, secrets or unnecessary generated files.
- Require explicit authorization before pushing, merging, force-pushing or performing destructive operations.

## Security

- Follow the principle of least privilege.
- Validate external inputs and handle errors explicitly.
- Avoid exposing sensitive information.
- Review security implications of new dependencies.
- Never disable security controls to bypass errors.

## Product and Approval

- Use `specifica_dashboard_gestionale.md` as the functional baseline. Read `ARCHITECTURE.md`, `PLANS.md` and `PROGRESS.md` before changing product behavior. Record approved departures with their SRS IDs, rationale, approver and date.
- Phase 0 covers analysis and planning. Product implementation, scaffolding and infrastructure provisioning start after explicit architecture approval. Record the decision in `PROGRESS.md`.
- Carry SRS identifiers through issues, contracts, tests and release evidence. Use the section and priority for requirements without an ID. Distinguish P0, P1 and P2 in scope changes.

## Workspace and Identity Boundaries

- Resolve identity, workspace state, active membership, enabled module, action and resource scope on the server. Apply deny-by-default policies to reads, writes, listings, counts, exports, downloads, subscriptions and background processing.
- Keep global identity, local memberships, platform governance and personal vault ownership separate. Require explicit delegation, fresh authentication and audit on sensitive actions. A role or a linked resource alone never grants access to private content.
- Keep workspace identifiers in tenant-owned references, storage, caches, jobs, search and audit. Test a second tenant and two differently privileged users in the same tenant. Exercise the production-equivalent database role and connection pool.
- Restrict cross-module writes to the owning module's contracts. Version API, event and persistence changes. Make retries, revocations, concurrent writes and partial failures part of acceptance.

## Data, Interface and Release Evidence

- Use synthetic fixtures and disposable test identities throughout development and testing. Separate development, staging and production identities, keys, databases, object storage and pipelines. Supply service credentials at runtime through environment-specific secret management.
- Keep vault encryption, decryption and recovery within the approved engine and trust boundary. Never implement cryptographic primitives or grant administrative access to personal decryption keys. Apply the independent release gates in SRS §6.9.
- Maintain a shared responsive core design system with light and dark themes, visible keyboard focus, accessible status feedback and explicit workspace context.
- Validate normal entry points using real dependencies and synthetic data. Test doubles belong in isolated tests. An unavailable integration stays disabled until its acceptance tests pass.
- Record the revision, environment, checks, results and outstanding defects in `PROGRESS.md` before marking a requirement verified. Use the phase gates in `PLANS.md` and the Definition of Done in SRS §15.3 for release decisions.
