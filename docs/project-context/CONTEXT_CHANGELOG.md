# Context Documentation Changelog

This document tracks updates and modifications to the persistent engineering knowledge base located in `docs/project-context/`.

---

## [v1.5.2] — 2026-12-16
### Refused Supabase Key
- **Trigger:** `401` on every page of the live site after the Supabase keys were replaced on Render.
- **Documents Updated:** `CHANGELOG.md` (1.5.1), `CURRENT_STATE.md` (tests, deployment), `KNOWN_ISSUES.md` (`OPS-01`, how to recognise a wrong key).

## [v1.5.1] — 2026-12-16
### Secrets Removed From the Git History
- **Trigger:** User request. `.env` and `apps/api/migrate.js` were removed from all commits; nothing else changed, and all commit numbers are new.
- **Documents Updated:** `KNOWN_ISSUES.md` (`OPS-01`, `ISSUE-01`), `CURRENT_STATE.md` (branch, deployment).

## [v1.5.0] — 2026-12-16
### Team Radio
- **Trigger:** User request for calls that work like a radio frequency and need no TURN account.
- **Documents Updated:**
  - `BUSINESS_RULES.md`: `BR-COMMS-05`. `API_REFERENCE.md`: section 8.5. `ARCHITECTURE.md`: section 5.1. `WORKFLOWS.md`: section 5. `DECISIONS.md`: ADR-009.
  - `FEATURE_CATALOG.md` (`FEAT-09`), `PROJECT_OVERVIEW.md`, `PROJECT_INDEX.md`, `FILE_OWNERSHIP_MAP.md`, `REPOSITORY_MAP.md`: the new feature and its files.
  - `KNOWN_ISSUES.md`: `ISSUE-04`, `ISSUE-09` and `ISSUE-12` mention the radio; new `ISSUE-32` (limits of the radio).
  - `CURRENT_STATE.md`, `CHANGELOG.md`: 1.5.0 and its test results.

## [v1.4.2] — 2026-12-16
### Six Repaired Features: Documents Brought in Line With the Code
- **Trigger:** User request to finish the six items that still did not work (calls, live map, Team page, dashboard figures, sign-out after an hour, lost photos).
- **Documents Updated:**
  - `CHANGELOG.md`, `CURRENT_STATE.md`: 1.4.2, test results, and what has not been tested.
  - `KNOWN_ISSUES.md`: `ISSUE-04`, `ISSUE-09` and `ISSUE-28` rewritten; resolved rows corrected.
  - `BUSINESS_RULES.md`: `BR-COMMS-01` (who gets live positions), `BR-COMMS-02` (contacts, call ids, end reasons), `BR-ISSUE-09` (where files are kept), rate limit of `/auth/refresh`.
  - `API_REFERENCE.md`: `GET /calls/contacts`, `locationAgeMs`, definitions of the dashboard counters, call events and acknowledgements.
  - `ARCHITECTURE.md`, `WORKFLOWS.md`, `FEATURE_CATALOG.md`, `PROJECT_OVERVIEW.md`, `PROJECT_INDEX.md`: removed statements that calls carry no sound and that the map does not work; 1.4.1 had left them in.
  - `TESTING_AND_OPERATIONS.md`, `DEPENDENCIES_AND_INTEGRATIONS.md`: storage and TURN settings, map worker script.
  - `FILE_OWNERSHIP_MAP.md`, `REPOSITORY_MAP.md`: new files.

## [v1.4.1] — 2026-12-15
### Operational & UI Bugfixes (Calls, Live Map, Team, Dashboard, Refresh Tokens, Render Storage)
- **Trigger:** User report of six remaining broken behaviors (`ISSUE-20`, `ISSUE-21`, `ISSUE-23`, `ISSUE-26`, `ISSUE-08`, `ISSUE-05`).
- **Documents Updated:**
  - `KNOWN_ISSUES.md`: Moved `ISSUE-05`, `ISSUE-08`, `ISSUE-20`, `ISSUE-21`, `ISSUE-22`, `ISSUE-23`, `ISSUE-24`, and `ISSUE-26` to Resolved; updated `ISSUE-10` and `PLAN-01`.
  - `CURRENT_STATE.md`: Updated test count (492/492 in 21 files), build/lint status, capability statuses, and remaining actions.
  - `API_REFERENCE.md`: Documented `POST /auth/refresh`, session response fields, `GET /users/locations` coordinates, `GET /issues/stats/dashboard` counts, and Supabase Storage signed redirects.
  - `FILE_OWNERSHIP_MAP.md`: Added `supabase-storage.service.ts`, `routing-storage.service.ts`, and updated `map/page.tsx` and `team/page.tsx` descriptions.
  - `CHANGELOG.md` and `CONTEXT_CHANGELOG.md`: Logged `1.4.1` changes (including `ISSUE-24`, `ISSUE-31`, and MapLibre worker sync) and documentation sync.

## [v1.4.0] — 2026-12-15
### Security and Correctness Hardening, and a Review of Every Document Against the Code
- **Trigger:** User request for a complete project audit, and approval of the first (critical) stage of the resulting plan.
- **Documents Updated:**
  - `API_REFERENCE.md`: Rewritten from the code: all routes, request rules, error codes, rate limits, socket events and who receives them.
  - `BUSINESS_RULES.md`: Rewritten: status table, visibility, assignment, deletion, attachment, escalation, calling and location rules. Defaults that still need a product decision are marked.
  - `KNOWN_ISSUES.md`: Rewritten: actions for the owner (`OPS-…`), open issues with evidence, resolved issues.
  - `CURRENT_STATE.md`: New test and build results; capabilities now say what works, what is partial and what is broken.
  - `CHANGELOG.md`: Added 1.4.0.
  - `ARCHITECTURE.md`, `WORKFLOWS.md`, `FEATURE_CATALOG.md`, `PROJECT_OVERVIEW.md`, `PROJECT_INDEX.md`: Corrected sign-in, real-time, escalation, upload and call descriptions and diagrams.
  - `DATABASE_SCHEMA.md`: Added `RoundRobinCursor` and missing columns; noted unused columns, the manager/subordinate naming trap and the missing migrations.
  - `DECISIONS.md`: Amended ADR-002, ADR-003, ADR-004 and ADR-006; added ADR-007 (one visibility rule, one status table) and ADR-008 (signed attachment links).
  - `DEPENDENCIES_AND_INTEGRATIONS.md`, `REPOSITORY_MAP.md`, `FILE_OWNERSHIP_MAP.md`: New files and packages; removed ones taken out.
  - `TESTING_AND_OPERATIONS.md`: Node.js minimum, full list of settings, seed command, warning about the old e2e suite, and what to do about "Exited with status 1" on Render.
  - `AGENTS.md`: Corrected the authentication, real-time and escalation lines.
- **Corrected Assumptions:**
  - Tokens were never checked by the Passport strategy; the guard always asked Supabase.
  - Protection against opening other people's issues existed only for status changes.
  - Events did not reach "all connected clients": browsers could not connect to the socket at all.
  - Calls and the live map are not finished, and the web app does not use the `/calls` endpoints.
  - Node.js 20 is not enough to run the API.
- **Remaining Gaps:**
  - There is no root `README.md`, and the two application READMEs are still framework templates.
  - Rules marked "default — confirm with product" in `BUSINESS_RULES.md` need a decision.

## [v1.3.0] — 2026-10-15
### Interactive Issue Detail Modal, Full Status Stepper & Evidence Lightbox
- **Trigger:** User request to show full status and enable coordinators to view attached images upon clicking an issue.
- **Documents Updated:**
  - `FILE_OWNERSHIP_MAP.md`: Added `IssueDetailModal.tsx` under Shared Context & Client Providers.
  - `FEATURE_CATALOG.md`: Added `FEAT-08` detailing interactive ticket inspection, full status progress stepper, photo evidence lightbox, and field proof upload.
  - `CURRENT_STATE.md`: Logged new capability and updated passing test and build metrics.
  - `CHANGELOG.md`: Added engineering changelog entry for `IssueDetailModal` and backend attachment synchronization.
  - `CONTEXT_CHANGELOG.md`: Logged documentation sync for v1.3.0.

## [v1.2.0] — 2026-10-15
### Complete Website Responsive Optimization & Production Hardening
- **Trigger:** Full-suite responsive audit and optimization across 320px–2560px viewports for all pages, layouts, navigation, forms, modals, tables, and telemetry components.
- **Documents Updated:**
  - `CURRENT_STATE.md`: Documented responsive audit status, verified Next.js 16 build passing (0 TS errors), 23/23 API unit tests passing, and mobile-first architectural updates.
  - `CHANGELOG.md`: Detailed breakdown of responsive layout fixes across `Sidebar.tsx`, `globals.css`, `layout.tsx`, `page.tsx`, `issues/page.tsx`, `tasks/page.tsx`, `report/page.tsx`, `map/page.tsx`, `team/page.tsx`, `calls/page.tsx`, `landing/page.tsx`, and provider overlays.
  - `CONTEXT_CHANGELOG.md`: Logged documentation sync for v1.2.0.

## [v1.1.0] — 2026-10-15
### Role Permissions, Concurrency Cursor, and Location Controls
- **Trigger:** Implementation of 6-tier designation hierarchy, round-robin cursor, task assignment matrix, and coordinator location sharing controls.
- **Documents Updated:**
  - `CURRENT_STATE.md`: Updated operational test counts (23 unit tests), Web build verification status, and implemented capability checklist.
  - `CHANGELOG.md`: Documented full backend and frontend changes for role hierarchy, round-robin, and location sharing.
  - `CONTEXT_CHANGELOG.md`: Logged documentation sync for v1.1.0.

## [v1.0.0] — 2026-10-12

### Initialized Engineering Knowledge System
- **Trigger:** Master Instruction to establish persistent project context and self-updating documentation.
- **Documents Created:**
  - `AGENTS.md`: Persistent agent operating guidelines, documentation reading order, and rules against repetitive full-repo scanning.
  - `docs/project-context/PROJECT_INDEX.md`: Master navigation index and entry point.
  - `docs/project-context/PROJECT_OVERVIEW.md`: High-level problem statement, user personas, roles, and boundaries.
  - `docs/project-context/ARCHITECTURE.md`: Monorepo architecture, module map, WebSocket room routing, WebRTC signaling, and Mermaid diagrams.
  - `docs/project-context/REPOSITORY_MAP.md`: Workspace structure, file boundaries, and directory layout.
  - `docs/project-context/FEATURE_CATALOG.md`: Complete feature-by-feature specification cross-linking code, endpoints, and data models.
  - `docs/project-context/DATABASE_SCHEMA.md`: Prisma schema models, fields, enums, relations, constraints, and ER diagram.
  - `docs/project-context/API_REFERENCE.md`: REST endpoints and bidirectional WebSocket event contracts.
  - `docs/project-context/BUSINESS_RULES.md`: Core invariants (round-robin dispatch, supervisor verification gate, IDOR rules, 2-hr SLA escalation).
  - `docs/project-context/WORKFLOWS.md`: End-to-end lifecycle workflows (incident report to verification, escalation, live tracking, WebRTC calls).
  - `docs/project-context/TESTING_AND_OPERATIONS.md`: Verified commands, test executions, operations guide, environment variable catalog (zero secrets).
  - `docs/project-context/DEPENDENCIES_AND_INTEGRATIONS.md`: Inventory of verified packages, runtimes, and external integrations.
  - `docs/project-context/KNOWN_ISSUES.md`: Verified technical debt and architectural constraints.
  - `docs/project-context/DECISIONS.md`: Architecture Decision Records (ADR-001 through ADR-006).
  - `docs/project-context/CHANGELOG.md`: Engineering changelog tracing project phases and Git commit evolution.
  - `docs/project-context/CURRENT_STATE.md`: Operational snapshot of current verified build status.
  - `docs/project-context/FILE_OWNERSHIP_MAP.md`: Precise mapping of responsibilities to files for fast selective retrieval.
  - `docs/project-context/CONTEXT_CHANGELOG.md`: This maintenance log.
- **Corrected Assumptions:**
  - Verified that local passwords in PostgreSQL are deprecated in favor of authoritative Supabase GoTrue Auth.
  - Verified that MapLibre GL worker is served locally from `/public/maplibre-worker.mjs` to eliminate edge CDN CORS errors.
  - Identified that legacy `apps/api/prisma/seed.ts` has schema drift (singular `role`), whereas `quick-seed.js` and `custom-seed.js` use the current array schema (`roles: Role[]`).
- **Remaining Gaps:**
  - Long-term S3 cloud storage provider for attachments (interface exists, cloud driver pending).
