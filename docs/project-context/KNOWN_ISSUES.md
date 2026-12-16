# Known Issues & Technical Debt

Confirmed bugs, limitations and technical debt, each with evidence. Last reviewed against the code: **2026-12-16**.

Issue IDs are permanent: resolved items move to section 4 and their IDs are never reused.

---

## 1. Actions Only the Project Owner Can Take

| ID | Action | Why |
| :--- | :--- | :--- |
| `OPS-01` | **First of all:** replace the Supabase service-role key, the Supabase JWT secret and the database password (steps below). | The root `.env` file was committed from 3 to 15 October 2026, and an old version of `apps/api/migrate.js` contained the service-role key. Both files were removed from the history of all branches on 2026-12-16, but the repository was public until then, and GitHub still shows the old commits to anybody who knows their number. Until the values are replaced, anyone who has them can read and change all data and sign in as any user. |
| `OPS-02` | Find out whether `migrate.js` or `custom-seed.js` was ever run against production. Accounts ending in `@test.com` under Authentication → Users in Supabase mean that the seed was. | Both gave every account the same, easily guessed password, and five of the seed's accounts are admins. Delete those accounts or give them new passwords. |
| `OPS-03` | Set `WEB_ORIGIN` (the web app's origin) on the API host **before** deploying this version. | The API now refuses to start in production without it. Render always counts as production. |

**Steps for `OPS-01`** (menu names in Supabase may differ slightly; its own guide is [Rotate leaked API keys](https://supabase.com/docs/guides/security/rotate-leaked-api-keys)):

1. **Settings → API Keys:** create a new secret key and a new publishable key. The old-style keys cannot be replaced one by one any more, and Supabase plans to retire them in early 2027 anyway.
2. On the API host and in `apps/api/.env`, put the secret key in `SUPABASE_SERVICE_ROLE_KEY` and the publishable key in `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Old and new keys work side by side, so nothing breaks yet. Check that signing in works and, with a test address, that `POST /auth/register` does: the new keys have not been tried with this project. If Supabase refuses a key, the API answers `503` and logs "Invalid API key"; up to 1.5.0 it answers `401`, like for a wrong password or an expired session.
3. **Settings → API Keys:** deactivate the legacy `anon` and `service_role` keys. This can be undone if something still needs them.
4. **Settings → JWT Keys:** migrate the JWT secret, rotate to the new key, then revoke the legacy secret. Nothing in this repository depends on it.
5. **Database → Settings:** reset the database password, and update `DATABASE_URL` and `DIRECT_URL` in the same two places straight away.
6. Set `UPLOAD_URL_SECRET` to a new random value. `JWT_SECRET` leaked as well and would otherwise be used in its place. Versions before 1.4.0 do not start without `JWT_SECRET`, so delete it from the host only after deploying 1.4.0.
7. Last, ask GitHub Support to remove the cached old commits. (The files were removed from the history on 2026-12-16; every older copy of the repository has to be cloned again.) This is only clean-up: replacing the values is what makes the leaked ones useless.

---

## 2. Open Issues — API, Data & Operations

### `ISSUE-04`: No TURN Relay for WebRTC
- **Severity:** Medium.
- **Evidence:** [`webrtc.ts`](../../apps/web/src/lib/webrtc.ts) uses public STUN servers unless a TURN relay is configured, and none is.
- **Impact:** calls between two strict networks (common on mobile data and behind company firewalls) ring but do not connect. The call window then says so. The team radio (`BR-COMMS-05`) is not affected.
- **Remedy:** open an account with a TURN provider, set `NEXT_PUBLIC_TURN_URL`, `NEXT_PUBLIC_TURN_USERNAME` and `NEXT_PUBLIC_TURN_CREDENTIAL` where the web app is built, and build it again. Anybody who opens the site can read these values, so use an account with a usage limit. Short-lived credentials issued by the API would be safer.

### `ISSUE-06`: No Migrations, Almost No Indexes, No `onDelete` Policy
- **Severity:** High.
- **Evidence:** `apps/api/prisma/` contains only `schema.prisma` and the dev seed; the schema has a single `@@index` (redundant with a `@unique`).
- **Impact:** schema changes cannot be reviewed or rolled back, and list queries become sequential scans as data grows.
- **Remedy:** baseline with `prisma migrate diff`/`migrate resolve`, then add the indexes and delete rules as real migrations.

### `ISSUE-07`: Every Request Calls Supabase; Invalid Tokens Bypass the Rate Limiter
- **Severity:** High.
- **Evidence:** [`JwtAuthGuard`](../../apps/api/src/auth/guards/jwt-auth.guard.ts) calls `auth.getUser()` per request, and runs before `AppThrottlerGuard` (which needs the user id).
- **Impact:** added latency on every call, and a flood of junk tokens is refused but still reaches Supabase, which could exhaust its limits for real users.
- **Remedy:** verify tokens locally (JWKS) with a short-lived profile cache, and add a per-IP limit in front of authentication.

### `ISSUE-09`: Open Sockets Keep Their Original Permissions
- **Severity:** Medium.
- **Evidence:** [`RealtimeGateway`](../../apps/api/src/realtime/realtime.gateway.ts) authenticates and joins rooms once, at connection time.
- **Impact:** deactivating a user, changing roles or changing the hierarchy takes effect on the next HTTP request, but an already-open socket keeps receiving events, including live positions and the team radio, until it reconnects. The other way round, a manager sees a newly added person move only after reconnecting.
- **Remedy:** disconnect the user's sockets (`server.in('user:<id>').disconnectSockets()`) when any of these change.

### `ISSUE-10`: Account Management Is Partially Incomplete
- **Severity:** High.
- **Evidence / impact:**
  - No endpoint deactivates an account (`isActive` is enforced, but can only be changed in the database).
  - No password change or reset. (`POST /users` returns a one-time password and the Team page now displays it with a copy button once upon creation.)
  - There is no sign-up page, and self-registration does not verify that the e-mail address belongs to the person registering it.

### `ISSUE-11`: Unbounded Data
- **Severity:** Medium.
- **Evidence:** `GET /issues` has no pagination (hard cap of 500, newest first, so older issues become unreachable from the list); `GET /users/team` returns every user including e-mail addresses to supervisors, admins and managers; `LocationHistory` is never pruned.

### `ISSUE-12`: Single-Instance State
- **Severity:** Medium (only matters when running more than one API instance).
- **Evidence:** rate-limit counters, socket throttles, Socket.IO rooms and the radio channels live in process memory; there is no Redis adapter.
- **Impact:** with two instances, limits double and users on different instances miss each other's events. (Round-robin and escalation *are* safe across instances.)

### `ISSUE-13`: The Old E2E Suite Is Dangerous to Run
- **Severity:** High.
- **Evidence:** `npm run test:e2e -w apps/api` runs [`test/security-workflow.e2e-spec.ts`](../../apps/api/test/security-workflow.e2e-spec.ts) against whatever `.env` points to. It creates real Supabase users and database rows, never cleans up, and asserts on fields that do not exist.
- **Impact:** running it pollutes the live project. **Do not run it.** It is not part of `npm run test`.
- **Remedy:** replace it with a suite that runs on a throwaway Postgres with Supabase stubbed, and run that in CI (there is no CI today).

### `ISSUE-14`: Automatic Escalations Are Missing From the Issue Timeline
- **Severity:** Low.
- **Evidence:** `IssueStatusHistory.changedById` is required, so the job can only write to `AuditLog`.
- **Remedy:** make the column nullable in a migration and write a system history row.

---

## 3. Open Issues — Web App

### `ISSUE-25`: Report Page
- **Severity:** Medium.
- **Evidence:** [`report/page.tsx`](../../apps/web/src/app/report/page.tsx) requires GPS with no manual alternative (blocking desktop users and anyone who denies permission), keeps the old location for "Report Another Issue", and always says the issue was assigned even when no coordinator is available.

### `ISSUE-32`: Limits of the Team Radio
- **Severity:** Medium.
- **Evidence:** [`RadioProvider.tsx`](../../apps/web/src/components/RadioProvider.tsx) runs in the page. The server sends each listener a copy of the sound.
- **Impact:**
  - The radio works only while the app is open. A phone that is locked or shows another app may go silent; "Keep the screen on" only prevents automatic locking.
  - While somebody talks, each listener costs about 9 KB a second of outgoing traffic, or roughly 30 MB per hour of speech. The number of listeners a free Render instance can serve has not been measured.
  - An iPhone with its silent switch on may play nothing. Not tested.
- **Remedy:** a native app (or wrapper) for listening in the background; Opus for a third of the traffic once all supported browsers can encode it.

### `ISSUE-28`: Misleading or Dead UI
- **Severity:** Low.
- **Evidence:** buttons without handlers (Filter, Roles, Chat, ⋮); placeholder pricing on `/landing`, which signed-out visitors cannot reach because the sign-in screen wraps every route; "ledger"/"node" wording in a civic-issue tracker.

### `ISSUE-29`: Accessibility
- **Severity:** Medium.
- **Evidence:** 94 `onClick` handlers, several on non-focusable elements; no element uses `role="dialog"`, and modals do not trap focus; 9–10 px low-contrast text.

### `ISSUE-30`: Unused Dependencies, Two Lockfiles, No CI
- **Severity:** Low.
- **Evidence:** `multer` and `@nestjs/mau` (API), `zustand` and `framer-motion` (web) are never imported; `package-lock.json` and `pnpm-lock.yaml` are both committed; there is no CI workflow and no root `README.md`.

---

## 4. Resolved

| ID | What it was | Resolved |
| :--- | :--- | :--- |
| `ISSUE-01` | Credentials in the repository (`.env`, `migrate.js`) | `.env` was removed on 2026-10-15 and `migrate.js` on 2026-12-15. Both were removed from the git history on 2026-12-16. **The values must still be replaced: `OPS-01`.** |
| `ISSUE-02` | `prisma/seed.ts` incompatible with the schema | 2026-12-15 — replaced, together with `quick-seed.js` and `custom-seed.js`, by the guarded `prisma/dev-seed.js`. **Accounts they created may still exist: `OPS-02`.** |
| `ISSUE-03` | Unused catch parameter in `realtime.gateway.ts` | 2026-12-15 — lint is clean (0 warnings) |
| `ISSUE-27` | Task deadlines were stored shifted by the user's time-zone difference (the form sent a local time without a zone, and the server read it as its own) | 2026-12-15 — the form sends the exact moment. Tasks created earlier keep their shifted deadline. |
| `ISSUE-05` | Attachments lived only on local disk and were lost on Render free-plan restarts | 2026-12-15 — on Render they go to a private Supabase bucket. 2026-12-16 — the bucket is prepared at startup and a public one is refused. Photos lost before that cannot be recovered. |
| `ISSUE-08` | Users were signed out after about an hour | 2026-12-15 — `POST /auth/refresh` and automatic renewal. 2026-12-16 — outages and a second tab no longer sign the user out. |
| `ISSUE-20` | Calls rang without sound or picture, and a second call took over the first | 2026-12-15 — first repair. 2026-12-16 — call logic rewritten around one call with its own id; sound no longer waits for the first picture. Two strict networks still need `ISSUE-04`. |
| `ISSUE-21` | Live Map started empty and was not a map | 2026-12-15 — real map, and `GET /users/locations` returns coordinates. 2026-12-16 — supervisors and managers receive live movement as well, not only the positions at page load. |
| `ISSUE-22` | Location sharing control fell out of step across reloads and mounted instances | 2026-12-16 — one `LocationSharingProvider` for the whole app; the controls only display its state. |
| `ISSUE-23` | Team page could not add users (`role` vs `roles[]`), mislabelled badges, and crashed on search | 2026-12-15 — fixed `roles[]`/`designations[]` mapping, enabled user creation for `ADMIN`/`SUPERVISOR`, added role/designation selectors, and displayed the one-time `temporaryPassword`. |
| `ISSUE-26` | Dashboard figures and online indicators were wrong | 2026-12-15 — figures come from `GET /issues/stats/dashboard`. 2026-12-16 — unassigned and overdue count open work only, citizens are no longer counted as team. |
| `ISSUE-24` | Status menus on Issues, Tasks, and `IssueDetailModal` offered invalid/same-state transitions (e.g. `Issue is already ACCEPTED`) | 2026-12-15 — added `apps/web/src/lib/issueWorkflow.ts` mirroring `BR-ISSUE-02` / `BR-ISSUE-04` so menus show only valid next steps and guard against no-op transitions. |
| `ISSUE-31` | Lists did not reload after a WebSocket reconnect | 2026-12-15 — Dashboard, Issues, Tasks, and Live Map pages now reload data when `isConnected` becomes true. |

The security and correctness problems found by the December 2026 audit and fixed the same day are listed in [`CHANGELOG.md`](CHANGELOG.md) under 1.4.0.

---

## 5. Incomplete or Planned Features

| Feature ID | Description | Current State |
| :--- | :--- | :--- |
| `PLAN-01` | S3 / Cloudflare R2 storage adapter | `IStorageService` is backed by `RoutingStorageService` (`LocalStorageService` + `SupabaseStorageService`); S3/R2 driver remains optional for non-Supabase buckets. |
| `PLAN-02` | Audit coverage | Services write `AuditLog` for issue creation, assignment, status, priority, deletion and escalation, and for user creation and role changes. Not covered: sign-ins, calls, location-sharing changes. There is no screen for reading the log. |
| `PLAN-03` | Push notifications (Web Push / FCM) | Real-time notifications only reach open browser tabs. |
