# Business Rules & Invariants

This document specifies the non-negotiable business rules, validation constraints, and operational invariants enforced by the system. Every rule below is enforced **on the server**; the web UI only mirrors them.

Rules marked **(default — confirm with product)** are sensible defaults chosen during the December 2026 hardening pass that the product owner has not signed off yet.

---

## 1. Authentication & Role Invariants (`BR-AUTH`)

### BR-AUTH-01: Public Self-Registration Privilege Limitation
- **Rule:** Users who self-register via `POST /auth/register` are unconditionally `CITIZEN` with the `STUDENT` designation.
- **Invariant:** Clients cannot inject roles, designations or any other profile field: the request DTO only declares `email`, `password`, `name`, and the global `ValidationPipe` (`whitelist`) drops everything else.
- **Input policy:** e-mail is trimmed and lower-cased; password 8–72 characters (policy applies to new passwords only, so older accounts can still sign in); name ≤ 100 characters.
- **Atomicity:** the Supabase identity and the profile row are created as one unit. If the profile cannot be written, the identity is deleted again (no orphan accounts) and a unique-constraint race is reported as `409`.
- **Enforcement:** [`AuthService.register`](../../apps/api/src/auth/auth.service.ts), [`RegisterDto`](../../apps/api/src/auth/dto/register.dto.ts).

### BR-AUTH-02: Authoritative Identity Storage
- **Rule:** Supabase Auth is the only identity provider. No password is ever hashed or checked locally; the legacy `User.passwordHash` column is written as `''` and never read.
- **Enforcement:** [`AuthService.login`](../../apps/api/src/auth/auth.service.ts) → [`SupabaseAdminService.signInWithPassword`](../../apps/api/src/common/supabase-admin.service.ts). Unknown e-mail, wrong password and unconfirmed e-mail all return the same `401 Invalid email or password` (no account enumeration).

### BR-AUTH-03: Every Request Is Re-Validated and `isActive` Is Enforced
- **Rule:** [`JwtAuthGuard`](../../apps/api/src/auth/guards/jwt-auth.guard.ts) verifies the bearer token with Supabase, loads the profile (roles and designations always come from the database, never from the token or the client) and rejects deactivated accounts with `401` **even while their token is still valid**.
- **Logging:** the guard logs nothing — tokens and e-mail addresses never reach the logs.
- **Provider outage:** if Supabase is unreachable the API answers `503`, not `401`, so a provider hiccup does not sign everyone out.

### BR-AUTH-04: Account Provisioning (`POST /users`)
- **Who:** `SUPERVISOR` and `ADMIN` only (previously any `STAFF` could mint accounts).
- **Privilege ceiling:** an `ADMIN` may grant anything. Everyone else may only grant roles **strictly below** their own (`CITIZEN < STAFF < SUPERVISOR < ADMIN`), so a supervisor can create `CITIZEN` and `STAFF` accounts with the `STUDENT`, `COORDINATOR` or `INTERN` designation; `SUPERVISOR`/`ADMIN` roles and the `FACULTY`, `CORE` and `MANAGER` designations need an `ADMIN`.
- **Real accounts:** a Supabase identity is created with a random 16-character one-time password (returned once as `temporaryPassword`, never stored or logged) and the profile row is written with the **same id** plus the manager relationship and an audit record, in one transaction. Failure rolls the identity back.
- **Reporting manager:** the caller becomes the new user's manager; only an `ADMIN` may name another active user (the field is ignored from anyone else).
- **Not available yet:** there is no endpoint to deactivate an account or change a password (`ISSUE-10` in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md)); `isActive` is enforced, but can currently only be changed in the database.
- **Role changes (`PATCH /users/:id/roles`, `ADMIN` only):** validated enums, `ROLES_CHANGED` audit with old/new values, and the **last active administrator can never lose the `ADMIN` role**.
- **Enforcement:** [`UsersService.createUser`](../../apps/api/src/users/users.service.ts), [`UsersService.updateRolesAndDesignations`](../../apps/api/src/users/users.service.ts).

---

## 2. Issue Lifecycle & Verification Invariants (`BR-ISSUE`)

### BR-ISSUE-01: Automated Round-Robin Coordinator Assignment
- **Rule:** An `ISSUE` reported with no `assignedToId` is assigned to the next active `STAFF` user holding the `COORDINATOR` designation and starts as `ASSIGNED`.
- **Algorithm:** inside **one database transaction** the service takes `pg_advisory_xact_lock(hashtext('global'))`, reads the cursor ([`RoundRobinCursor`](../../apps/api/prisma/schema.prisma)), picks the **first coordinator id greater than the last assignee** (ids sorted; wraps to the first), advances the cursor and creates the issue. Concurrent reports therefore serialize and cannot pick the same coordinator, and a failed insert cannot advance the cursor.
- **Deactivated last assignee:** the rotation continues after that id; it does not restart at the first coordinator.
- **Fallback:** with no coordinator the issue stays `REPORTED` (`assignedToId: null`) and every active supervisor/admin is notified.
- **Direct assignment precedence:** an authorised caller who names an assignee bypasses round-robin and leaves the cursor untouched. Tasks (`type = TASK`) are never round-robined.
- **Type:** `POST /issues` always creates `type = ISSUE`; tasks only come from `POST /issues/tasks`.
- **Enforcement:** [`IssuesService.createRecord` / `pickNextCoordinator`](../../apps/api/src/issues/issues.service.ts).

### BR-ISSUE-02: Status State Machine & Supervisor Verification Gate
- **Rule:** status changes are only legal along the edges below ([`issue-workflow.ts`](../../apps/api/src/issues/issue-workflow.ts), the single source of truth). Actors are *relationships to the issue*: **SUPERVISOR** (role `SUPERVISOR`/`ADMIN`), **ASSIGNEE**, **MANAGER** (a `MANAGER`/`FACULTY`/`INTERN`/`CORE` who directly manages the assignee), **REPORTER**.

| From | To | Allowed actor(s) |
| :--- | :--- | :--- |
| `ASSIGNED` | `ACCEPTED`, `IN_PROGRESS` | ASSIGNEE, SUPERVISOR |
| `ASSIGNED` / `ACCEPTED` / `IN_PROGRESS` | `ESCALATED` | MANAGER, SUPERVISOR |
| `ACCEPTED` | `IN_PROGRESS`, `RESOLVED` | ASSIGNEE, SUPERVISOR |
| `IN_PROGRESS` | `RESOLVED` | ASSIGNEE, SUPERVISOR |
| `ESCALATED` | `IN_PROGRESS`, `RESOLVED` | ASSIGNEE, MANAGER, SUPERVISOR |
| `RESOLVED` | `VERIFIED`, `CLOSED` | SUPERVISOR |
| `RESOLVED` | `IN_PROGRESS` (reopen) | REPORTER, ASSIGNEE, SUPERVISOR |
| `VERIFIED` | `CLOSED`, `IN_PROGRESS` (overturned) | SUPERVISOR |
| `REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED`, `IN_PROGRESS`, `ESCALATED` | `REJECTED` | SUPERVISOR |
| `CLOSED`, `REJECTED` | — | **terminal, nobody** |

  `RESOLVED` and `VERIFIED` have no `REJECTED` edge (finished work is closed, or reopened, never "rejected"). Assignment (`REPORTED → ASSIGNED` and reassignment) is a separate action — see BR-ISSUE-06 — and `ESCALATED` is normally set by the escalation job (BR-ESCALATE-01).

- **Verification gate:** only `SUPERVISOR`/`ADMIN` can reach `VERIFIED` or `CLOSED`; anyone else attempting `VERIFIED` gets `403 Only supervisors or admins can verify issues`. A reporter can no longer resolve or close their own issue.
- **Status codes:** `409` when no such edge exists for anyone (illegal or no-op change, including anything out of a terminal state) or when the status changed concurrently (the update is conditional on the status that was read); `403` when the edge exists but the caller's relationship does not allow it; `404` when the issue is not visible to the caller.
- **Enforcement:** [`IssuesService.updateIssueStatus`](../../apps/api/src/issues/issues.service.ts), [`AuthorizationService.resolveIssueActors`](../../apps/api/src/auth/authorization.service.ts).

### BR-ISSUE-03: Object-Level Authorization (No IDOR)
- **Rule:** a user can only read or act on issues they may *see*. One predicate, [`AuthorizationService.getIssueVisibilityFilter`](../../apps/api/src/auth/authorization.service.ts), is used by the list, detail, history, attachments, dashboard statistics and mirrored by the realtime audience:
  - `SUPERVISOR`, `ADMIN`, `MANAGER` designation → every issue;
  - `FACULTY`, `INTERN`, `CORE` → issues they reported, issues assigned to them, and issues assigned to their **direct reports**;
  - other `STAFF` → issues they reported or are assigned;
  - everyone else (citizens) → only issues they reported.
- **Invariant:** an issue outside that scope answers **`404`** (indistinguishable from a non-existent id), never `403`, so ids cannot be probed.
- **Updating** additionally requires a relationship to the issue (reporter, assignee, the assignee's manager, or supervisor/admin); a user who can see an issue but has none gets `403 Not authorized to update this issue.`
- **Enforcement:** [`IssuesService.findVisibleCore`](../../apps/api/src/issues/issues.service.ts) and every public method that takes an issue id.

### BR-ISSUE-04: Role Restriction Boundaries (`restrictToRole`)
- **Rule:** a **task** may carry `restrictToRole`; users without that role (unless `ADMIN`) cannot change its **status** (assignment, priority and attachments follow their own rules and do not check it). Only `POST /issues/tasks` accepts the field; a citizen-reported `ISSUE` never has one, even if the client sends it.
- **Enforcement:** [`IssuesService.updateIssueStatus`](../../apps/api/src/issues/issues.service.ts), [`createRecord`](../../apps/api/src/issues/issues.service.ts).

### BR-ISSUE-05: Lifecycle Timestamp Auditing
- **Rule:** milestone timestamps are maintained by [`timestampPatch`](../../apps/api/src/issues/issue-workflow.ts): `ACCEPTED → acceptedAt`, `IN_PROGRESS → startedAt`, `RESOLVED → resolvedAt`, `VERIFIED → verifiedAt`, `CLOSED → closedAt`.
- **`startedAt`:** starting from `ASSIGNED`/`ACCEPTED` always stamps it (a reassignment restarts the clock). Resuming after an escalation or a reopen keeps the original value, unless work had never started — e.g. the SLA job escalated the issue while it was still waiting — in which case it is stamped then.
- **Reopening** (`RESOLVED`/`VERIFIED → IN_PROGRESS`) **clears** `resolvedAt` and `verifiedAt`.

### BR-ISSUE-06: Assignment Rules (`PATCH /issues/:id/assign`)
- **Rule:** the caller must be able to see the issue and pass the assignment matrix below (otherwise `403`); the assignee must be active and hold a staff-level role (`400`). The same matrix applies when an assignee is named while creating an issue or task.

| Caller | Issues (`canAssignIssue`) | Tasks (`canAssignTask`) |
| :--- | :--- | :--- |
| `ADMIN` | anyone | anyone |
| `SUPERVISOR` | anyone | anyone ¹ |
| `MANAGER` designation | direct reports | direct reports |
| `FACULTY` designation | direct reports | direct reports who are `INTERN`, `CORE` or `COORDINATOR` |
| `INTERN` / `CORE` designation | direct reports | direct reports who are `COORDINATOR` |
| `COORDINATOR`, `STUDENT`, plain `STAFF` | nobody ² | nobody |

  ¹ A supervisor who *also* holds `FACULTY`, `INTERN` or `CORE` is limited by that designation's row for tasks. ² A `COORDINATOR` or `STUDENT` designation blocks issue assignment even for a `SUPERVISOR`; only `ADMIN` overrides it.

- **"Direct reports"** means exactly one level of `UserRelationship`; grand-reports are not in scope.
- **Unknown assignee id:** `404` for admins (and for supervisors assigning issues); other callers get `403`, because an unknown id is never in their scope.
- **Assignable statuses:** `REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED`, `IN_PROGRESS`, `ESCALATED`. Assigning a `RESOLVED`, `VERIFIED`, `CLOSED` or `REJECTED` issue is `409` — assignment can no longer silently reopen finished work. Assigning to the person who already has it is `409` while it is still `ASSIGNED`; later on it is allowed and hands the work back to them as `ASSIGNED`.
- **Effect:** status becomes `ASSIGNED`; history records previous/new assignee and `MANUAL_REASSIGN`; both assignees are notified. On the live channel the previous one only learns that the issue is gone (BR-COMMS-03).

### BR-ISSUE-07: Priority Changes
- **Rule:** only a supervisor/admin, the assignee, or the assignee's manager may change priority; not on `CLOSED`/`REJECTED` issues (`409`); the change is audited (`PRIORITY_CHANGED`); an unchanged value is a silent no-op.

### BR-ISSUE-08: Deletion
- **Rule:** a reporter may withdraw their own issue only while it is `REPORTED`, `RECEIVED` or `ASSIGNED`; supervisors may delete anything except `VERIFIED`/`CLOSED`; only `ADMIN` may delete those. Deletion is one transaction (history, attachments, notifications about the issue, the issue) with an `ISSUE_DELETED` audit snapshot; stored files are removed after commit.

### BR-ISSUE-09: Attachments
- **Who/when:** the reporter, the assignee, or a supervisor/admin (an assignee's manager can see the issue but cannot attach files); not on `CLOSED`/`REJECTED` (`409`); at most 20 per issue (`409`).
- **Content:** the file is identified by its **bytes** (magic numbers), never by its name or declared MIME type: JPEG, PNG, GIF, WebP, MP4, MOV, WebM only; maximum 15 MB (`UPLOAD_MAX_BYTES`). Errors: `400` missing/empty file, `413` too large, `415` unsupported type. The stored name is server-generated (`<timestamp>-<random>.<ext>`); the client's filename is discarded.
- **Access:** attachments are **not** a public static directory. Every attachment URL handed to a client is a short-lived (default 1 h) HMAC-signed link minted only when the caller can see the issue, served by [`FilesController`](../../apps/api/src/storage/files.controller.ts) with `nosniff`, a sandboxing CSP, and forced download for anything that is not an image/video.
- **Where files are kept:** on local disk, or in a private Supabase Storage bucket. Render uses the bucket unless `UPLOAD_DIR` is set, because its free plan empties the disk on every restart. The API refuses a public bucket. With the bucket, a signed link redirects (`302`) to a Supabase link that works for 5 minutes.
- **Consistency:** if the database row cannot be written the stored file is removed again.

### BR-ISSUE-10: Atomicity and Side Effects
- **Rule:** every state change writes its records in the **same transaction** as the change: creation, assignment and status changes write `IssueStatusHistory` + `AuditLog`; priority changes, deletions and automatic escalations write `AuditLog` only (a history row requires a human author). Notifications and realtime broadcasts happen **after commit** and are best-effort: a failing notification or a down socket server never fails (or rolls back) the user's request.

---

## 3. SLA Escalation Invariants (`BR-ESCALATE`)

### BR-ESCALATE-01: Two-Hour SLA / Task Deadline
- **Rule:** an `ISSUE` still open **2 hours after creation**, or a `TASK` whose **deadline has passed**, is escalated to `ESCALATED`. A task with no deadline is never escalated by the job.
- **Candidates:** only `REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED`, `IN_PROGRESS` (a positive list). `VERIFIED`, `RESOLVED`, `CLOSED`, `REJECTED` and already-`ESCALATED` issues are never touched (the old implementation flipped `VERIFIED` issues back to `ESCALATED`). **Unassigned issues are included.**
- **Safety:** each flip is conditional on the status that was read, so a concurrent change or a second API instance finds nothing left to do (idempotent); at most 100 per run; one failing row is logged and skipped; the cron entry point can never throw. Every escalation writes an `ISSUE_ESCALATED` audit record (`actorId: null`, reason `SLA_2H_EXCEEDED` or `TASK_OVERDUE`).
- **Schedule:** every 30 minutes ([`EscalationService.handleIssueEscalations`](../../apps/api/src/escalation/escalation.service.ts)).

### BR-ESCALATE-02: Hierarchical Manager Notification
- **Rule:** **all active direct managers** of the assignee are notified; if there are none (or the issue is unassigned) every active supervisor/admin is notified instead. A failure to notify never undoes the escalation.
- **Schema trap:** `User.managerRelations` lists the rows in which that user **is the manager**; a user's own managers are found through `User.subordinateRelations` (or `UserRelationship.subordinateUserId`). The original job used the wrong one: issues of ordinary coordinators never escalated, and people who manage others were alerted about their own issue. Guarded by a schema-level test in [`escalation.service.spec.ts`](../../apps/api/src/escalation/escalation.service.spec.ts).

---

## 4. Communication & Geolocation Invariants (`BR-COMMS`)

### BR-COMMS-01: Location Tracking Permission Boundary
- **Rule:** live positions (`location:update`, `location:sharing_changed`) go only to the person's direct managers (`managers_of:<userId>`) and to supervisors, administrators and the `MANAGER` designation (`all_locations`) — never to peers or citizens — and only while the sender has `locationSharingEnabled`. **(default — confirm with product: supervisors and `MANAGER` were added on 2026-12-16, because they could already read the same positions over REST)**
- **Server-side controls:** the position is validated (finite, lat ±90, lng ±180, accuracy 0–100 000 m); the user id always comes from the authenticated socket (a forged `userId` in the payload is ignored); at most one broadcast per user per 2 s; database writes (`lastLocationAt` + `LocationHistory` row) at most every 15 s per user; the sharing flag is cached (15 s when on, 2 s when off).
- **REST:** `GET /users/:id/location` returns the *last stored* position to supervisors, admins and `MANAGER`-designated users for anyone, and to `FACULTY`/`INTERN`/`CORE` for their direct reports (`canViewUserLocation`), provided sharing is on.
- **Web app:** only the browser in which the user switched sharing on sends positions, from one tab, at least once a minute. Signing out switches sharing off. Nothing is sent while the app is closed. A position older than 5 minutes is shown as stale.
- **Enforcement:** [`RealtimeGateway.handleLocationUpdate`](../../apps/api/src/realtime/realtime.gateway.ts), [`AuthorizationService.canViewUserLocation`](../../apps/api/src/auth/authorization.service.ts).

### BR-COMMS-02: WebRTC Room Isolation and Calling Policy **(default — confirm with product)**
- **Rule:** call signalling (`call:signal`, `call:accept`, `call:reject`) is delivered strictly to the private room of the target (`user:<targetUserId>`), only if the calling policy allows the pair, with validated payloads (offer/answer/candidate, ≤ 20 KB), a per-user rate limit (60 per 5 s) and a **server-derived** caller name.
- **Policy:** `SUPERVISOR`/`ADMIN`/`MANAGER` may call any active user; `FACULTY`/`INTERN`/`CORE` may call their direct reports and their own managers; everyone else (coordinators, citizens) may call only their own direct managers. Signalling is allowed if either direction is allowed, so answers always get through.
- **Contacts:** `GET /calls/contacts` lists exactly the active people the caller may call, without e-mail addresses. A test compares the list with the policy for every pair of users.
- **One call at a time:** every call has an id (`callId`), and signals with another id are ignored. A second caller is told `busy`. A person without an open connection is reported as `unavailable` straight away. An unanswered call ends after 45 seconds (`no-answer`). If two people call each other at the same moment, the two attempts become one call. When a user answers or declines in one tab, their other tabs stop ringing (`call:handled`).
- **REST calls:** `POST /calls/initiate` applies the same policy; only the two participants may change a call, along legal transitions (`RINGING → ACCEPTED/REJECTED/MISSED/ENDED/FAILED`, `ACCEPTED → ENDED/FAILED`), as a conditional update. Strangers get `404`.

### BR-COMMS-03: Realtime Authentication and Audiences
- **Rule:** the Socket.IO handshake must carry the access token in `auth.token` (browsers cannot set headers on a WebSocket; a `Bearer` header is still accepted for non-browser clients). The token is verified once; the profile must exist and be active. Refusals are `unauthorized` (bad/expired token, unknown or deactivated user) or `unavailable` (identity provider down — clients retry).
- **Issue events** (`issue:new`, `issue:updated`, `issue:deleted`) go only to: the reporter, the assignee, the assignee's managers, `role:SUPERVISOR`, `role:ADMIN` and the `MANAGER` designation. They are never broadcast to everyone. When an issue is reassigned, the former assignee and their managers receive only an `issue:deleted` with its id, unless they may still see it for another reason.

### BR-COMMS-04: Notification Ownership
- **Rule:** a notification can only be marked read by its recipient; for anyone else the id behaves like a non-existent one (`404`).

### BR-COMMS-05: Team Radio **(default — confirm with product: who may use it)**
- **Rule:** everybody tuned in to a frequency hears whoever is talking on it, and nobody else does. Frequencies run from 88.0 to 108.0 in steps of 0.1; a frequency needs no setting up.
- **Who:** staff, supervisors and administrators, on every frequency. Citizens can neither listen nor see what is in use. The calling policy (`BR-COMMS-02`) does not apply: on the radio, coordinators can talk to each other.
- **One at a time:** the first to press the button has the frequency until they let go. Others are told who is talking. A transmission ends after 60 seconds, or after 3 seconds without sound.
- **One place per person:** switching the radio on in a second tab or device switches it off in the first.
- **Privacy:** the sound is relayed and never stored or logged. Everybody can see who is tuned in. It is encrypted on the way to and from the server, but not end to end: it passes through the API.
- **Enforcement:** [`RadioGateway`](../../apps/api/src/realtime/radio.gateway.ts).

---

## 5. Platform Invariants (`BR-PLATFORM`)

- **Input validation:** every request body/query is a DTO; unknown properties are dropped; invalid input is `400` with the field messages (submitted values are never echoed back); path ids must be UUIDs (`400`).
- **CORS / Socket.IO origins:** an explicit allow-list (`WEB_ORIGIN`, comma-separated); `*` is rejected at startup; **required in production** (and on Render, which is always treated as production).
- **Rate limits (each endpoint is counted separately, per user when authenticated, otherwise per client IP):** 120 requests/min per endpoint by default; `/auth/register` 5/min, `/auth/login` 10/min, `/auth/refresh` 20/min, `POST /users` 10/min, `POST /calls/initiate` 10/min, attachment upload 20/min, `/health/ready` 30/min. Counters are in-memory per instance. On protected routes authentication runs *before* the limiter, so requests with an invalid token are refused but not counted (`ISSUE-07` in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md)).
- **Fail-fast configuration:** startup validates the required environment and exits with one message naming every missing **variable name** (never a value). See [`TESTING_AND_OPERATIONS.md`](TESTING_AND_OPERATIONS.md).
