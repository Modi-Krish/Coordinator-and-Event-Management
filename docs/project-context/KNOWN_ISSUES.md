# Known Issues & Technical Debt

Confirmed bugs, limitations and technical debt, each with evidence. Last reviewed against the code: **2026-12-15**.

Issue IDs are permanent: resolved items move to section 4 and their IDs are never reused.

---

## 1. Actions Only the Project Owner Can Take

| ID | Action | Why |
| :--- | :--- | :--- |
| `OPS-01` | **First of all:** replace the Supabase service-role key, the Supabase JWT secret and the database password (steps below). | The root `.env` file was committed from 3 to 15 October 2026, and an old version of `apps/api/migrate.js` contained the service-role key. Deleting the files did not remove them from the git history. Until the values are replaced, anyone who can read the repository can read and change all data and sign in as any user. |
| `OPS-02` | Find out whether `migrate.js` or `custom-seed.js` was ever run against production. Accounts ending in `@test.com` under Authentication → Users in Supabase mean that the seed was. | Both gave every account the same, easily guessed password, and five of the seed's accounts are admins. Delete those accounts or give them new passwords. |
| `OPS-03` | Set `WEB_ORIGIN` (the web app's origin) on the API host **before** deploying this version. | The API now refuses to start in production without it. Render always counts as production. |

**Steps for `OPS-01`** (menu names in Supabase may differ slightly; its own guide is [Rotate leaked API keys](https://supabase.com/docs/guides/security/rotate-leaked-api-keys)):

1. **Settings → API Keys:** create a new secret key and a new publishable key. The old-style keys cannot be replaced one by one any more, and Supabase plans to retire them in early 2027 anyway.
2. On the API host and in `apps/api/.env`, put the secret key in `SUPABASE_SERVICE_ROLE_KEY` and the publishable key in `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Old and new keys work side by side, so nothing breaks yet. Check that signing in works and, with a test address, that `POST /auth/register` does: the new keys have not been tried with this project.
3. **Settings → API Keys:** deactivate the legacy `anon` and `service_role` keys. This can be undone if something still needs them.
4. **Settings → JWT Keys:** migrate the JWT secret, rotate to the new key, then revoke the legacy secret. Nothing in this repository depends on it.
5. **Database → Settings:** reset the database password, and update `DATABASE_URL` and `DIRECT_URL` in the same two places straight away.
6. Set `UPLOAD_URL_SECRET` to a new random value. `JWT_SECRET` leaked as well and would otherwise be used in its place. Versions before 1.4.0 do not start without `JWT_SECRET`, so delete it from the host only after deploying 1.4.0.
7. Last, remove `.env`, `apps/api/migrate.js` and `apps/api/uploads/` from the git history (for example with `git filter-repo`) and force-push; everybody then has to clone again. This is only clean-up: replacing the values is what makes the leaked ones useless.

---

## 2. Open Issues — API, Data & Operations

### `ISSUE-04`: No TURN Relay for WebRTC
- **Severity:** Medium.
- **Evidence:** [`CallProvider.tsx`](../../apps/web/src/components/CallProvider.tsx) configures public STUN servers only.
- **Impact:** calls fail behind symmetric NATs and restrictive firewalls (common on mobile networks).
- **Remedy:** add a managed TURN server. Fix `ISSUE-20` first; until then no call connects reliably anyway.

### `ISSUE-05`: Attachments Live on Local Disk
- **Severity:** High on Render's free plan (the disk is wiped on every deploy and restart), Medium elsewhere.
- **Evidence:** [`LocalStorageService`](../../apps/api/src/storage/local-storage.service.ts).
- **Impact:** evidence photos disappear and their links answer `404`; files are not shared between instances.
- **Remedy:** an S3/R2 adapter behind `IStorageService` (`PLAN-01`), or a persistent disk via `UPLOAD_DIR`.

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

### `ISSUE-08`: No Refresh Token
- **Severity:** Medium.
- **Evidence:** `/auth/login` returns only `access_token`; [`api.ts`](../../apps/web/src/lib/api.ts) clears the session and reloads on `401`.
- **Impact:** users are signed out about once an hour, losing unsaved input.

### `ISSUE-09`: Open Sockets Keep Their Original Permissions
- **Severity:** Medium.
- **Evidence:** [`RealtimeGateway`](../../apps/api/src/realtime/realtime.gateway.ts) authenticates and joins rooms once, at connection time.
- **Impact:** deactivating a user, changing roles or changing the hierarchy takes effect on the next HTTP request, but an already-open socket keeps receiving events until it reconnects.
- **Remedy:** disconnect the user's sockets (`server.in('user:<id>').disconnectSockets()`) when any of these change.

### `ISSUE-10`: Account Management Is Incomplete
- **Severity:** High.
- **Evidence / impact:**
  - No endpoint deactivates an account (`isActive` is enforced, but can only be changed in the database).
  - No password change or reset. `POST /users` returns a one-time password, but the Team page does not display it, so accounts created from the UI cannot sign in until somebody resets the password in Supabase.
  - There is no sign-up page, and self-registration does not verify that the e-mail address belongs to the person registering it.

### `ISSUE-11`: Unbounded Data
- **Severity:** Medium.
- **Evidence:** `GET /issues` has no pagination (hard cap of 500, newest first, so older issues become unreachable from the list); `GET /users/team` returns every user including e-mail addresses to supervisors, admins and managers; `LocationHistory` is never pruned.

### `ISSUE-12`: Single-Instance State
- **Severity:** Medium (only matters when running more than one API instance).
- **Evidence:** rate-limit counters, socket throttles and Socket.IO rooms live in process memory; there is no Redis adapter.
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

### `ISSUE-20`: Calls Ring but Carry No Sound or Picture
- **Severity:** High.
- **State (checked in Chrome, 2026-12-15):** ringing, accepting, declining, hanging up and releasing the microphone work. The connection itself never leaves the `new` state, so the screen says "In Call" but nothing is heard.
- **Evidence:** [`CallProvider.tsx`](../../apps/web/src/components/CallProvider.tsx) — `onicecandidate` closes over `targetId` before it is set, so both sides drop their ICE candidates; both `<video>` elements are `hidden`; a second incoming call takes over the screen of a call in progress; the `/calls` API is never used, so there is no call history.

### `ISSUE-21`: Live Map Starts Empty
- **Severity:** High.
- **Evidence:** [`map/page.tsx`](../../apps/web/src/app/map/page.tsx) requests `/users/team-locations`, which does not exist (the route is `/users/locations`), and swallows the `404`. That route also returns only each person's sharing status, not their coordinates. Fix the event handler at the same time: `location:sharing_changed` carries `locationSharingEnabled`, but the page reads `enabled`, so it would mark everyone who switches sharing *on* as disabled. The page also projects points into a plain box instead of drawing a map. On the dashboard, `/users/team` has no coordinates, so staff only appear after a live update, and the default centre is San Francisco.

### `ISSUE-22`: Location Sharing Control Gets Out of Step
- **Severity:** Medium.
- **Evidence:** [`LocationSharingControl.tsx`](../../apps/web/src/components/LocationSharingControl.tsx) reads its initial state from the copy of the user saved at sign-in and does not resume tracking after a reload, so it can show "Live" while nothing is being sent (or the reverse). It is mounted two or three times per page, each with its own state.

### `ISSUE-23`: Team Page
- **Severity:** High.
- **Evidence:** [`team/page.tsx`](../../apps/web/src/app/team/page.tsx) reads `role`, but the API returns `roles[]`. The "add user" form is therefore unreachable, every badge reads "Citizen", and typing a search that does not match a name throws and blanks the page. See also `ISSUE-10` for the one-time password.

### `ISSUE-24`: Status Menus Offer Changes the API Refuses
- **Severity:** Low.
- **Evidence:** the menus on the Issues and Tasks pages and in [`IssueDetailModal.tsx`](../../apps/web/src/components/IssueDetailModal.tsx) list fixed options rather than the legal next steps (`BR-ISSUE-02`). The refusal and its reason are shown, but the option should not be offered. The Issues page also shows "Assigned" for statuses that are missing from its menu.

### `ISSUE-25`: Report Page
- **Severity:** Medium.
- **Evidence:** [`report/page.tsx`](../../apps/web/src/app/report/page.tsx) requires GPS with no manual alternative (blocking desktop users and anyone who denies permission), keeps the old location for "Report Another Issue", and always says the issue was assigned even when no coordinator is available.

### `ISSUE-26`: Dashboard Numbers Are Wrong
- **Severity:** Medium.
- **Evidence:** [`page.tsx`](../../apps/web/src/app/page.tsx) computes KPIs in the browser: "critical" counts `HIGH` and ignores `CRITICAL`, "open" includes `VERIFIED` and `REJECTED` issues as well as tasks, trends are a constant `0`, and every team member is shown as online. The correct figures are already available from `GET /issues/stats/dashboard`.

### `ISSUE-28`: Misleading or Dead UI
- **Severity:** Low.
- **Evidence:** static "Connected to Signal Server / ICE Nodes Active" lines on the Calls page; buttons without handlers (Filter, Roles, Chat, ⋮); placeholder pricing on `/landing`, which signed-out visitors cannot reach because the sign-in screen wraps every route; "ledger"/"node" wording in a civic-issue tracker.

### `ISSUE-29`: Accessibility
- **Severity:** Medium.
- **Evidence:** 94 `onClick` handlers, several on non-focusable elements; no element uses `role="dialog"`, and modals do not trap focus; 9–10 px low-contrast text.

### `ISSUE-31`: Lists Are Not Refreshed After a Reconnect
- **Severity:** Medium.
- **Evidence:** the Dashboard, Issues, Tasks and Live Map pages load their data once, when they open, and then rely on socket events. Events sent while the connection was down are not repeated.
- **Impact:** after a network drop or an API restart the page shows old data although the indicator says "ONLINE", until it is refreshed.
- **Remedy:** reload the list when `isConnected` turns true again.

### `ISSUE-30`: Unused Dependencies, Two Lockfiles, No CI
- **Severity:** Low.
- **Evidence:** `multer` and `@nestjs/mau` (API), `zustand` and `framer-motion` (web) are never imported; `package-lock.json` and `pnpm-lock.yaml` are both committed; there is no CI workflow and no root `README.md`.

---

## 4. Resolved

| ID | What it was | Resolved |
| :--- | :--- | :--- |
| `ISSUE-01` | Credentials in the repository (`.env`, `migrate.js`) | `.env` was removed on 2026-10-15 and `migrate.js` on 2026-12-15. **Both are still in the git history, and the values are still valid: `OPS-01`.** |
| `ISSUE-02` | `prisma/seed.ts` incompatible with the schema | 2026-12-15 — replaced, together with `quick-seed.js` and `custom-seed.js`, by the guarded `prisma/dev-seed.js`. **Accounts they created may still exist: `OPS-02`.** |
| `ISSUE-03` | Unused catch parameter in `realtime.gateway.ts` | 2026-12-15 — lint is clean (0 warnings) |
| `ISSUE-27` | Task deadlines were stored shifted by the user's time-zone difference (the form sent a local time without a zone, and the server read it as its own) | 2026-12-15 — the form sends the exact moment. Tasks created earlier keep their shifted deadline. |

The security and correctness problems found by the December 2026 audit and fixed the same day are listed in [`CHANGELOG.md`](CHANGELOG.md) under 1.4.0.

---

## 5. Incomplete or Planned Features

| Feature ID | Description | Current State |
| :--- | :--- | :--- |
| `PLAN-01` | S3 / Cloudflare R2 storage adapter | `IStorageService` is in place and attachments are already served through signed URLs; the cloud driver is pending. |
| `PLAN-02` | Audit coverage | Services write `AuditLog` for issue creation, assignment, status, priority, deletion and escalation, and for user creation and role changes. Not covered: sign-ins, calls, location-sharing changes. There is no screen for reading the log. |
| `PLAN-03` | Push notifications (Web Push / FCM) | Real-time notifications only reach open browser tabs. |
