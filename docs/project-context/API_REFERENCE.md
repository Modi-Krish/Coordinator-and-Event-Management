# API & WebSocket Reference

Base API URL: `http://localhost:3001` (dev) / production defined via `NEXT_PUBLIC_API_URL` (web) — the API itself is configured with `WEB_ORIGIN` (allowed browser origins).
Authentication header: `Authorization: Bearer <access_token>` (a Supabase access token, obtained from `/auth/login` or `/auth/register`).

Last verified against the code: **2026-12-15**. Every route and socket event below has at least one automated spec.

---

## 0. Conventions

### 0.1 Requests
- JSON bodies (`Content-Type: application/json`), except the attachment upload (`multipart/form-data`).
- Every body/query is validated by a DTO (`class-validator`) through one global `ValidationPipe` (`whitelist: true`, `transform: true`). **Unknown properties are silently dropped** (so a client can never inject `type`, `roles`, `restrictToRole`, …). Strings are trimmed; a blank optional string counts as "absent".
- Path ids (`:id`, `:issueId`) must be UUIDs, otherwise `400`.
- Enumerations (server side, `apps/api/prisma/schema.prisma`):
  - `Role`: `CITIZEN` · `STAFF` · `SUPERVISOR` · `ADMIN`
  - Designations (strings): `STUDENT` · `COORDINATOR` · `INTERN` · `CORE` · `FACULTY` · `MANAGER`
  - `IssueStatus`: `REPORTED` · `RECEIVED` · `ASSIGNED` · `ACCEPTED` · `IN_PROGRESS` · `RESOLVED` · `VERIFIED` · `CLOSED` · `REJECTED` · `ESCALATED`
  - `Priority`: `LOW` · `MEDIUM` · `HIGH` · `CRITICAL`; `IssueType`: `ISSUE` · `TASK`
  - `CallStatus`: `RINGING` · `ACCEPTED` · `REJECTED` · `MISSED` · `ENDED` · `FAILED`; call type: `AUDIO` · `VIDEO`

### 0.2 Errors
All errors use Nest's envelope: `{ "statusCode": 400, "message": "…" | ["…"], "error": "Bad Request" }`. Validation failures return `message` as an **array of field messages**; submitted values are never echoed back.

| Status | Meaning in this API |
| :--- | :--- |
| `400` | Validation failed, malformed id, or a business precondition (e.g. assignee deactivated, empty upload) |
| `401` | Missing/invalid/expired token, unknown or **deactivated** account |
| `403` | Authenticated but not allowed (role gate, or no relationship to the issue for this change) |
| `404` | Not found **or not visible to you** (issues, notifications and calls never reveal that an id exists) |
| `409` | Illegal state change, duplicate, or concurrent modification |
| `413` / `415` | Upload too large / unsupported file content |
| `429` | Rate limit exceeded |
| `503` | Identity provider or database unavailable (clients may retry) |

### 0.3 Rate limits (per user when authenticated, otherwise per client IP; in-memory per instance)
Each endpoint is counted **separately**. Default **120 requests / minute per endpoint**; responses carry `X-RateLimit-Limit`, `-Remaining` and `-Reset`, and a `429` adds `Retry-After`. Tighter: `POST /auth/register` 5/min · `POST /auth/login` 10/min · `POST /users` 10/min · `POST /calls/initiate` 10/min · `POST /issues/:id/attachments` 20/min · `GET /health/ready` 30/min.

### 0.4 Browser / transport security
CORS allow-list from `WEB_ORIGIN` (never `*`; methods `GET, POST, PATCH, DELETE, OPTIONS`; headers `Authorization, Content-Type`), `helmet` security headers, `X-Powered-By` removed, trusted-proxy handling for per-IP limits (`TRUST_PROXY`, default 1 hop in production).

---

## 1. System endpoints

| Endpoint | Auth | Response |
| :--- | :--- | :--- |
| `GET /` | public | `"Hello World!"` (legacy) |
| `GET /health` | public | `200 { "status": "ok", "uptime": <seconds> }` — liveness, touches nothing external. **Render's `healthCheckPath`.** |
| `GET /health/ready` | public (30/min) | `200 { "status": "ready" }` when `SELECT 1` succeeds, else `503 Database unavailable` |

---

## 2. Authentication (`/auth`)

#### `POST /auth/register`
- **Purpose:** self-registration. Always creates a `CITIZEN` with the `STUDENT` designation; the Supabase identity and the profile row are created as one unit (rolled back together).
- **Auth:** public · **Rate limit:** 5/min.
- **Body:** `{ "email": string(email, ≤254), "password": string(8–72), "name": string(1–100) }` — e-mail is trimmed and lower-cased. Any other property (e.g. `roles`) is ignored.
- **Response `201`:** `{ "access_token": "ey…", "refresh_token": "…", "expires_in": 3600, "user": { "id", "email", "name", "roles": ["CITIZEN"], "designations": ["STUDENT"], "locationSharingEnabled": false } }`
- **Errors:** `400` validation / weak password · `409 Email already registered` · `429` · `503`.

#### `POST /auth/login`
- **Purpose:** password sign-in through Supabase. No password is ever checked locally.
- **Auth:** public · **Rate limit:** 10/min.
- **Body:** `{ "email": string, "password": string(1–128) }` (no strength policy, so older accounts can still sign in).
- **Response `201`** (Nest's default for `POST`; the old docs said `200`): same shape as register (`access_token`, `refresh_token`, `expires_in`, `user`). `lastLoginAt` is recorded on a best-effort basis.
- **Errors:** `401 Invalid email or password` (unknown e-mail, wrong password and unconfirmed e-mail look identical) · `401 User profile not found` · `401 Account is deactivated` · `400` · `429` · `503`.

#### `POST /auth/refresh`
- **Purpose:** exchange a Supabase `refresh_token` for a new `access_token`, `refresh_token`, `expires_in`, and current DB `user` profile.
- **Auth:** public · **Rate limit:** 20/min.
- **Body:** `{ "refresh_token": string(1–512) }`.
- **Errors:** `401 Invalid or expired refresh token` · `401 User profile not found` · `401 Account is deactivated` · `400` · `429` · `503`.

---

## 3. Issues & Tasks (`/issues`)

All routes require a Bearer token (guards: `JwtAuthGuard` → throttler → `RolesGuard`). An issue that the caller cannot **see** (visibility rule, `BR-ISSUE-03`) answers `404` on every route below.

An *issue payload* is the Prisma issue with `reportedBy` / `assignedTo` (`{ id, name, designations, phone }`) and `attachments` (each with `uploadedBy` and a **signed, expiring `fileUrl`**, `fileSize` as a number). `GET /issues/:id` additionally contains `history` (oldest first, each with `changedBy`).

#### `POST /issues`
- **Purpose:** report an issue (`type` is always `ISSUE`). Without `assignedToId` the next active coordinator is chosen round-robin inside the creating transaction (`BR-ISSUE-01`); with none available the issue stays `REPORTED` and supervisors/admins are notified.
- **Roles:** `CITIZEN`, `STAFF`, `SUPERVISOR`, `ADMIN`.
- **Body** (`ReportIssueDto`): `title` (required, ≤200) · `description` (≤5000) · `category` (≤100) · `priority` (`Priority`, default `MEDIUM`) · `locationLat` (−90…90) · `locationLng` (−180…180) · `address` (≤500) · `assignedToId` (UUID; direct assignment, subject to the assignment rules, `BR-ISSUE-06`) · `deadline` (ISO-8601, e.g. `2026-12-31T10:30` from a `datetime-local` input is accepted).
- **Response `201`:** issue payload. **Side effects:** `issue:new` to the issue's audience, `notification:new` to the assignee (or supervisors).

#### `POST /issues/tasks`
- **Purpose:** create an operational task (`type = TASK`).
- **Roles:** `STAFF`, `SUPERVISOR`, `ADMIN` (+ the assignment matrix for the chosen assignee).
- **Body** (`CreateTaskDto`): everything from `ReportIssueDto` plus `restrictToRole` (`Role`; only users with that role — or admins — may change the task's status).
- **Assignee:** optional. Tasks are never round-robined: without one the task is created as `REPORTED` and supervisors/admins are notified. Anyone holding the `COORDINATOR` or `STUDENT` designation, or the `CITIZEN` role, gets `403` if they name an assignee.
- **Response `201`:** issue payload.

#### `GET /issues`
- **Purpose:** the issues the caller may see, **newest first, at most 500**.
- **Query:** `type=ISSUE|TASK` (anything else → `400`).
- **Response `200`:** array of issue payloads (with attachments, without history).

#### `GET /issues/stats/dashboard`
- **Purpose:** counters computed under the same visibility rule.
- **Response `200`:** `{ "issues": { total, open, inProgress, resolved, escalated, critical, unassigned }, "tasks": { total, pending, inProgress, completed, overdue } }`.
- **Definitions:** *open* = `REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED`, `IN_PROGRESS`, `ESCALATED`. *inProgress* = `ACCEPTED`, `IN_PROGRESS`. *resolved*/*completed* = `RESOLVED`, `VERIFIED`, `CLOSED`. *pending* = `REPORTED`, `RECEIVED`, `ASSIGNED`. *critical*, *unassigned* and *overdue* (deadline passed) count open items only.

#### `GET /issues/:id` · `GET /issues/:id/history`
- Issue detail with timeline / the raw status history (`[{ oldStatus, newStatus, remarks, changedBy, previousAssigneeId, newAssigneeId, assignmentMethod, createdAt }]`, oldest first). `404` when not visible.

#### `PATCH /issues/:id/status`
- **Purpose:** move the issue along the state machine (`BR-ISSUE-02`).
- **Body:** `{ "status": IssueStatus, "remarks"?: string(≤1000) }` — invalid enum → `400`.
- **Rules:** `409` illegal/no-op edge or concurrent change · `403` edge exists but you are not the right actor (`Only supervisors or admins can verify issues` for `VERIFIED`) · task `restrictToRole` enforced · timestamps maintained (`BR-ISSUE-05`).
- **Response `200`:** issue payload. **Side effects:** history + audit row (same transaction), `issue:updated`, notifications to the other parties.

#### `PATCH /issues/:id/assign`
- **Roles:** `STAFF`, `SUPERVISOR`, `ADMIN` (+ assignment matrix, `BR-ISSUE-06`).
- **Body:** `{ "assigneeId": UUID, "remarks"?: string(≤1000) }`.
- **Errors:** `403` assignee outside your scope · `404` unknown assignee (admins, and supervisors assigning issues; `403` for everyone else) · `400` inactive or non-staff assignee · `409` issue is `RESOLVED`/`VERIFIED`/`CLOSED`/`REJECTED`, still `ASSIGNED` to that same user, or changed concurrently.
- **Response `200`:** issue payload (status `ASSIGNED`). **Side effects:** history + audit row (same transaction); notifications to the new assignee and, on a reassignment, the previous one (`ISSUE_REASSIGNED`); `issue:updated` to everyone who may see the issue, and `issue:deleted` to those who no longer may (section 8.4).

#### `PATCH /issues/:id/priority`
- **Roles:** `STAFF`, `SUPERVISOR`, `ADMIN`, and additionally only supervisors/admins, the assignee or the assignee's manager (`403` otherwise); `409` on `CLOSED`/`REJECTED`.
- **Body:** `{ "priority": Priority }`. **Response `200`:** issue payload (unchanged value → no-op, no event).

#### `POST /issues/:id/attachments`
- **Purpose:** attach evidence. **Rate limit:** 20/min.
- **Who:** the reporter, the assignee, or a supervisor/admin (not on `CLOSED`/`REJECTED`; max 20 per issue → `409`).
- **Request:** `multipart/form-data`, field `file` (one file). Allowed content (checked by magic bytes, not by name/declared type): **JPEG, PNG, GIF, WebP, MP4, MOV, WebM**; max **15 MB** (`UPLOAD_MAX_BYTES`). The stored name is server-generated.
- **Errors:** `400` no/empty file · `413` too large · `415` unsupported content · `403`/`409`/`404` as above.
- **Response `201`:** attachment (`{ id, issueId, fileUrl (signed), fileType, mimeType, fileSize, uploadedBy, createdAt }`). **Side effect:** `issue:updated`.

#### `DELETE /issues/:id`
- **Rules:** `BR-ISSUE-08` (reporter while `REPORTED`/`RECEIVED`/`ASSIGNED`; supervisor unless `VERIFIED`/`CLOSED`; admin anything) → otherwise `403`.
- **Response `200`:** `{ "success": true }`. One transaction removes attachments rows, the issue's notifications, history and the issue, and writes an `ISSUE_DELETED` audit snapshot; stored files are deleted after commit; `issue:deleted` is emitted (payload: the bare id string).

---

## 4. Attachment files (`/uploads`)

#### `GET /uploads/issues/:issueId/:filename?exp=<unix>&sig=<hex>`
- **Not a public directory any more.** The URL only works with the `exp`/`sig` pair that the API put into `fileUrl` when an authorised user fetched the issue (HMAC-SHA-256, default lifetime 1 h = `UPLOAD_URL_TTL_SECONDS`). Re-fetch the issue to get a fresh link.
- **Responses:** `200` file from local disk (supports `Range`; `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, max-age=300`; images/video inline, anything else forced to download) or `302` redirect to a 5-minute signed Supabase Storage URL when `supabase` storage is active (`RENDER=true` without `UPLOAD_DIR`, or `STORAGE_DRIVER=supabase`) · `403 This link is invalid or has expired` · `404` unsafe file name / missing file / `400` malformed `issueId`.
- No bearer token is needed (the signature is the credential), so `<img>`/`<video>` tags work.

---

## 5. Users & Teams (`/users`)

#### `POST /users`
- **Roles:** `SUPERVISOR`, `ADMIN` only. **Rate limit:** 10/min.
- **Purpose:** provision a real, sign-in-capable account (Supabase identity + profile with the same id + hierarchy link + audit, rolled back together).
- **Body** (`CreateUserDto`): `email` (required) · `name` (required, ≤100) · `phone` (≤32) · `roles` (1–4 unique `Role`s; default `["STAFF"]`) **or** the single-role form `role` · `designations` (unique, from the list in §0.1; upper-cased) · `reportingManagerId` (UUID; honoured for `ADMIN` callers only — everyone else becomes the manager).
- **Privilege ceiling (`BR-AUTH-04`):** only roles strictly below the caller's; only `ADMIN` may grant `ADMIN`/`SUPERVISOR` or the `FACULTY`/`CORE`/`MANAGER` designations → `403`.
- **Response `201`:** `{ "user": { id, name, email, phone, roles, designations, status, isActive, locationSharingEnabled, createdAt }, "temporaryPassword": "<16 chars>" }` — **shown once**, never stored or logged; hand it to the new user out-of-band.
- **Errors:** `409 Email already registered` · `404 Reporting manager not found` · `403` · `400` · `429`.

#### `GET /users/team`
- **Purpose:** supervisors, admins and `MANAGER`-designated users get **all users**; everyone else gets their **direct reports**. Fields: `id, name, email, roles, designations, status, isActive, locationSharingEnabled, lastLocationAt`. (The all-users + e-mail exposure is a known item, see `KNOWN_ISSUES.md`.)

#### `GET /users/hierarchy`
- Two levels down from the caller: `[{ id, managerUserId, subordinateUserId, relationshipType, createdAt, subordinate: { id, name, email, phone, roles, designations, status, isActive, locationSharingEnabled, createdAt, managerRelations: [{ relationshipType, subordinate: { id, name, designations, roles, status, locationSharingEnabled } }] } }]`. (`managerRelations` is the schema's name for "people this user manages".) Not used by the web app yet.
- Until December 2026 this returned whole user rows, including the legacy `passwordHash`, and the second level repeated each person instead of listing their reports.

#### `GET /users/locations`
- **Purpose:** location status and latest coordinates (when `locationSharingEnabled` is `true`) of the users the caller may see (same scope as `/users/team`): `[{ userId, name, designations, status, locationSharingEnabled, lastLocationAt, locationAgeMs, locationStatus, lat, lng, accuracy }]` where `locationAgeMs` is the age of the position by the server's clock, and `locationStatus` is `LIVE` (≤ 5 min), `STALE`, `SHARING_DISABLED` or `UNAVAILABLE`, and `lat`/`lng`/`accuracy` are `null` when sharing is disabled or no history exists.

#### `GET /users/:id/location`
- **Purpose:** last known position. `403` unless `canViewUserLocation`; `404` for an unknown user (it used to answer `200 SHARING_DISABLED`).
- **Response `200`:** `{ "locationStatus": "SHARING_DISABLED"|"UNAVAILABLE", "location": null }` or `{ "locationStatus": "LIVE"|"STALE", "lastLocationAt", "location": { "latitude", "longitude", "accuracy" } }`.

#### `PATCH /users/me/location-sharing`
- **Body:** `{ "enabled": boolean }` (strict boolean, else `400`). **Response `200`:** `{ id, name, locationSharingEnabled, lastLocationAt }`.

#### `PATCH /users/:id/roles`
- **Roles:** `ADMIN` only. **Body:** `{ "roles"?: Role[], "designations"?: Designation[] }` (at least one). Validated enums; audited as `ROLES_CHANGED`; `409 Cannot remove the last active administrator`; `404` unknown user.
- **Response `200`:** the updated user (public fields).

---

## 6. Calls (`/calls`)

Bearer token required; no role gate (the calling policy applies, `BR-COMMS-02`).

#### `GET /calls/contacts`
- The active people the caller may call, by name: `[{ id, name, roles, designations }]`. Same policy as `POST /calls/initiate`.

#### `POST /calls/initiate`
- **Body:** `{ "recipientId": UUID, "callType": "AUDIO" | "VIDEO" }` (case-insensitive). **Rate limit:** 10/min.
- **Errors:** `400` calling yourself · `404` recipient unknown/inactive · `403 You are not allowed to call this user`.
- **Response `201`:** the `Call` row (`status: RINGING`) with `initiatedBy`. **Side effect:** `call:incoming` to `user:<recipientId>` only.

#### `PATCH /calls/:id/status`
- **Body:** `{ "status": CallStatus }`. Only the two participants (anyone else → `404`); legal transitions only (`409` otherwise, `403` wrong party): `RINGING → ACCEPTED|REJECTED` (recipient), `→ MISSED` (initiator), `→ ENDED` (initiator), `→ FAILED` (either); `ACCEPTED → ENDED|FAILED` (either). Sets `startedAt`/`endedAt`/`durationSeconds`; conditional update → `409` on a race.
- **Response `200`:** the `Call` row.

#### `GET /calls`
- The caller's last **100** calls, newest first, with the other party's name.

---

## 7. Notifications (`/notifications`)

#### `GET /notifications`
- The caller's last **50** notifications, newest first.

#### `PATCH /notifications/:id/read`
- Marks the notification read (`isRead`, `readAt`). Scoped to the recipient in the query itself: someone else's id (or a non-existent one) → `404`. **Response `200`:** the notification.

---

## 8. WebSocket (Socket.IO, `RealtimeGateway`)

Connect to the API origin (`ws://<API_URL>`; transports `websocket`, `polling`). CORS follows `WEB_ORIGIN`.

### 8.1 Authentication
- **Browser clients** pass the access token in the handshake: `io(API_URL, { auth: { token } })` (browsers cannot set headers on a WebSocket). Non-browser clients may instead send `Authorization: Bearer <token>`.
- The token is verified **once**, in a Socket.IO middleware, against Supabase; the profile must exist and be active. Roles/designations come from the database.
- A refused handshake fails with `connect_error` whose `message` is `unauthorized` (missing/invalid token, unknown or deactivated user — do **not** retry) or `unavailable` (identity provider down — retry later).

### 8.2 Rooms (joined automatically after authentication)
`user:<id>` · `role:<ROLE>` for each role · `designation:<NAME>` for each designation · `all_locations` (supervisors, admins and the `MANAGER` designation) · `managers_of:<subordinateId>` for every direct report (users who can manage others only).

### 8.3 Inbound events (client → server)
Every handler validates its payload and replies with an acknowledgement `{ status }`.

| Event | Payload | Behaviour / ack `status` |
| :--- | :--- | :--- |
| `location:update` | `{ lat (−90…90), lng (−180…180), accuracy? (0…100000) }` | `ok` · `invalid` · `throttled` (more than one per 2 s) · `sharing_disabled`. Persists `lastLocationAt` + a `LocationHistory` row at most every 15 s per user; relays to `managers_of:<you>` + `all_locations`. The sender id always comes from the socket. |
| `location:sharing_changed` | `{ enabled: boolean }` | `ok` (+ `locationSharingEnabled`) · `invalid`. No-op when it already matches the cached state; otherwise updates the flag and notifies managers/admins. |
| `call:signal` | `{ targetUserId: UUID, callId?: UUID, signal: { type: 'offer'\|'answer'\|'candidate', … } (≤ 20 KB), isVideo?: boolean }` | `ok` · `invalid` · `rate_limited` (60 per 5 s) · `forbidden` (calling policy) · `unavailable` (the other person has no open connection). Relays to `user:<targetUserId>` in the order received. |
| `call:accept` / `call:reject` | `{ callerId: UUID, callId?: UUID, reason? }` (`reason`, for `call:reject`: `busy`, `declined`, `ended`, `no-answer` or `failed`) | `ok` · `invalid` · `rate_limited` · `forbidden`; relays `call:accepted` / `call:rejected` to `user:<callerId>` and `call:handled` to the sender's own other connections. `call:reject` also ends a running call. |

### 8.4 Outbound events (server → client)
| Event | Audience | Payload |
| :--- | :--- | :--- |
| `issue:new`, `issue:updated` | reporter · assignee · the assignee's managers · `role:SUPERVISOR` · `role:ADMIN` · `designation:MANAGER`. **Never everyone.** An `issue:updated` can be the first a client hears of an issue (it was just assigned to them), so add it if it is not in the list yet. | issue payload (with signed attachment URLs) |
| `issue:deleted` | *Deletion:* the same audience. *Reassignment:* the former assignee and their managers, except those who may still see the issue. Either way it means "drop it": the REST API now answers `404` for that person. | the bare issue id (string) |
| `location:update` | `managers_of:<userId>` + `all_locations` | `{ userId, lat, lng, accuracy?, timestamp }` |
| `location:sharing_changed` | same | `{ userId, locationSharingEnabled, timestamp }` |
| `notification:new` | `user:<recipientId>` | `Notification` row |
| `call:incoming` | `user:<recipientId>` | `{ callId, callType, caller: { id, name } }` |
| `call:signal` | `user:<targetUserId>` | `{ fromUserId, callId?, callerName (server-derived), isVideo?, signal }` |
| `call:accepted` / `call:rejected` | `user:<callerId>` | `{ responderId, callId?, reason? }` |
| `call:handled` | the sender's own other connections | `{ peerId, callId? }`: answered or ended in another tab, stop ringing |

### 8.5 Team radio (`RadioGateway`, `BR-COMMS-05`)
Same connection and authentication as above. All state is in memory.

| Event (client → server) | Payload | Ack |
| :--- | :--- | :--- |
| `radio:join` | `{ frequency: number }` (88.0–108.0, steps of 0.1) | `{ status: 'ok', frequency, listeners: [{ id, name }], speaker: { id, name } \| null }` · `invalid` · `forbidden` (citizens) · `rate_limited` (40 per 10 s). Leaves the previous frequency. Send it again after every reconnect. |
| `radio:leave` | – | `ok` |
| `radio:active` | – | `{ status: 'ok', channels: [{ frequency, listeners }] }` · `forbidden` |
| `radio:talk` | – | `ok` · `{ status: 'busy', speaker }` · `not_tuned` |
| `radio:audio` | one binary packet, 5–1024 bytes | none. Dropped unless the sender is the speaker; at most 150 per 5 s. |
| `radio:release` | – | `ok` |

| Event (server → client) | Audience | Payload |
| :--- | :--- | :--- |
| `radio:state` | everybody on the frequency | `{ frequency, listeners, speaker }`, whenever one of them changes |
| `radio:audio` | everybody on the frequency except the speaker | the packet, unchanged |
| `radio:cut_off` | the speaker | `{ reason: 'time_limit' \| 'no_sound' }` |
| `radio:replaced` | the person's other connection | –: the radio was switched on elsewhere |

**Packet:** 60 ms of sound at 16,000 samples a second, IMA ADPCM: `int16` first sample (little endian), `uint8` step index, one unused byte, then 480 bytes with two samples each (low half first). See [`radioCodec.ts`](../../apps/web/src/lib/radioCodec.ts).
