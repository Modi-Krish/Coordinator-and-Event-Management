# Engineering Changelog

This changelog records verified software modifications, architectural milestones, and fixes committed to the repository.

---

## [1.5.1] — 2026-12-16

### A Refused Supabase Key Is No Longer Reported as a Wrong Password
- **Summary:** when Supabase refuses the API's own key ("Invalid API key", "Legacy API keys are disabled"), the API now answers `503` and logs the reason. It used to answer `401`, which signed everybody out or looked like a wrong password. Found while replacing the leaked keys (`OPS-01`). Only the API changes.
- **Verification:** `npm run test -w apps/api`: 549 of 549 tests in 22 files; `npm run lint -w apps/api`: no findings; API build passes. The installed Supabase library was run against a local server that refuses the key, to confirm the form of the error. Deployed to Render on 2026-12-16; Supabase accepts both keys set there.

## [1.5.0] — 2026-12-16

### Team Radio
- **Summary:** staff choose a frequency from 88.0 to 108.0, hold a button and talk; everybody on that frequency hears them. The sound goes through the API, so it needs no TURN relay and works on every network on which the app itself works. The database schema is unchanged. Deploy the API and the web app together.
- **API:** new `RadioGateway` with the socket events `radio:*` ([`API_REFERENCE.md`](API_REFERENCE.md), rules in `BR-COMMS-05`). One person talks at a time, for up to a minute. Citizens are refused. Nothing is stored.
- **Web app:** new page `/radio`. While the radio is on, a bar at the bottom of every other page shows it and has its own talk button. The radio returns after a reload or a lost connection, is silent during a call, and can keep the phone's screen on.
- **Sound:** 16,000 samples a second, compressed to 8 KB a second (IMA ADPCM), so no codec support is needed from the browser. About 0.2 s from mouth to ear on one computer, plus the network.
- **Verification:**
  - `npm run test -w apps/api`: 547 of 547 tests in 22 files. `npm run lint -w apps/api`: no findings. Both production builds pass.
  - Chrome against the real API, four people on two frequencies, and everything of 1.4.2 again: 137 of 137 checks.
  - Not tested: real phones and mobile networks, Safari and Firefox, many listeners at once.

## [1.4.2] — 2026-12-16

### Calls, Live Map, Team Page, Dashboard, Session and Photo Storage: Finished and Tested
- **Summary:** 1.4.1 repaired six broken features but had not been run end to end. Running it in a real browser showed remaining faults; this release fixes them. The database schema is unchanged. Deploy the API and the web app together.
- **Calls (`ISSUE-20`):**
  - Each call has its own id, so signals from an earlier call can no longer disturb the current one.
  - Sound plays through its own `<audio>` element. Before, a video call stayed silent until the first picture arrived.
  - Handled: no camera, microphone refused, busy, offline, declined, missed, no answer after 45 seconds, both people calling at once, the same user in two tabs, a server restart during the call, and closing the page. The camera and microphone are always released.
  - New `GET /calls/contacts`: the people the caller may call. The Calls page used to list only direct reports, so coordinators could not call their own manager. Nobody can call themselves any more.
  - Added a ringtone. Several TURN addresses can be given, separated by commas; faulty settings fall back to STUN.
- **Live map and location sharing (`ISSUE-21`, `ISSUE-22`):**
  - Sharing now runs in one place for the whole app (`LocationSharingProvider`). It keeps running when the user changes page, resumes after a reload, and sends a position at least every minute, so a person standing still no longer turns stale.
  - Only the device where sharing was switched on sends positions. Signing out stops it.
  - **Changed access:** supervisors and the `MANAGER` designation now receive the live position feed. They could already read the same positions over REST (`BR-COMMS-01`).
- **Session (`ISSUE-08`):** an outage of the API or Supabase no longer signs the user out, and two tabs no longer use up each other's refresh token. Signing in or out applies to all tabs.
- **Team page (`ISSUE-23`):** sensible default designation per role; no Call button for yourself or for deactivated accounts.
- **Dashboard (`ISSUE-26`):** "unassigned" and "overdue" count open work only; the team figure counts active staff without citizens; "live" comes from actual positions.
- **Photos (`ISSUE-05`):** the private bucket is prepared when the API starts, and a bucket that is public is refused. A Supabase rate limit (`429`) counts as a temporary error.
- **Build:** `npm run dev` and `npm run build` copy the map worker from the installed MapLibre version, so the two cannot drift apart.
- **Verification:**
  - `npm run test -w apps/api`: 527 of 527 tests in 21 files. `npm run lint -w apps/api`: no findings. Both production builds pass.
  - Chrome against the real API, a throwaway PostgreSQL and a simulated Supabase: 85 of 85 checks.
  - Not tested: the real Supabase project and its storage, a real TURN relay, phones, Safari and Firefox.

## [1.4.1] — 2026-12-15

### Runtime, Session, Map, Team, Call & Persistent Storage Fixes
- **Summary:** Resolves the remaining high-priority operational and UI defects from `1.4.0`: silent WebRTC calls, empty live map, unreachable Team user creation, wrong dashboard KPIs, 1-hour session expiry, and ephemeral attachment loss on Render's free tier.
- **Backend Changes:**
  - **Session Refresh (`ISSUE-08`):** Added `SupabaseAdminService.refreshSession`, `RefreshDto`, and `POST /auth/refresh`. `POST /auth/login` and `POST /auth/register` now include `refresh_token` and `expires_in`.
  - **Persistent Attachment Storage (`ISSUE-05`):** Added `SupabaseStorageService` and `RoutingStorageService` behind `IStorageService`, plus `getStorageDriver` / `getSupabaseStorageBucket` in `common/env.ts`. Automatically stores attachments in a private Supabase Storage bucket when `RENDER=true` without `UPLOAD_DIR` (or when `STORAGE_DRIVER=supabase` / `SUPABASE_STORAGE_BUCKET` is set), and `FilesController` issues `302` redirects to short-lived signed storage URLs.
  - **Locations & Dashboard Stats (`ISSUE-21`, `ISSUE-26`):** `UsersService.getTeamLocations` now includes latest `lat`, `lng`, and `accuracy` when `locationSharingEnabled` is `true`; `IssuesService.getDashboardStats` now counts all open issue states (`REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED`, `IN_PROGRESS`, `ESCALATED`), completed states (`RESOLVED`, `VERIFIED`, `CLOSED`), and `critical` open issues.
- **Frontend Changes:**
  - **WebRTC Calls (`ISSUE-20`):** Fixed stale `targetId` closure in `CallProvider.tsx`, queued early ICE candidates until `remoteDescription` is set, switched audio-only calls to a dedicated `<audio>` element with gesture priming and reference-stable `srcObject` assignment, displayed remote/local `<video>` elements with camera toggle for video calls, surfaced real ICE/connection status (`Connecting media...` vs `Connected`), checked socket `call:signal` acks, added optional `NEXT_PUBLIC_TURN_*` / `NEXT_PUBLIC_ICE_SERVERS` support, and auto-rejected second incoming calls while busy.
  - **Live Map & Location Sharing (`ISSUE-21`, `ISSUE-22`):** Fixed `map/page.tsx` to call `/users/locations`, read `locationSharingEnabled`, render a MapLibre GL map with layer filters, `Dark`/`Streets` basemap switcher, `Recenter` control, visible staff labels, and reload on socket reconnect; synced `/public/maplibre-worker.mjs` and `/public/maplibre-gl-shared.mjs` to `maplibre-gl@6.12.0` and replaced dynamic `<Map key>` remounting with `MapRef` `jumpTo`/`flyTo` on both `/map` and `/`. Updated `LocationSharingControl.tsx` to resume `watchPosition` on reload when enabled and sync sibling instances.
  - **Team Page (`ISSUE-23`, `ISSUE-10`):** Fixed `roles[]` / `designations[]` mapping, enabled user creation for `ADMIN` and `SUPERVISOR`, fixed search crashes, wired role filtering, and displayed the one-time `temporaryPassword` with a copy button after creation.
  - **Dashboard (`ISSUE-26`):** Wired `app/page.tsx` to `GET /issues/stats/dashboard` and `GET /users/locations`, fixed `CRITICAL`/escalation checks, computed real average resolution times, and replaced hardcoded `"online"` / `"0"` indicators.
  - **Auto Token Renewal (`ISSUE-08`):** Updated `lib/api.ts`, `AuthProvider.tsx`, `SocketProvider.tsx`, and `Sidebar.tsx` to store `refresh_token`, proactively refresh before expiry, deduplicate `401` retries, and reconnect sockets on renewal.
  - **Legal Status Transition Menus (`ISSUE-24`):** Added `lib/issueWorkflow.ts` mirroring `BR-ISSUE-02` / `BR-ISSUE-04` and wired `issues/page.tsx`, `tasks/page.tsx`, and `IssueDetailModal.tsx` to display only valid next status steps, guard against no-op transitions, and reload lists on socket reconnect.
- **Verification:**
  - `npm run test -w apps/api` passed 492/492 tests in 21 files.
  - `npm run lint -w apps/api` passed with 0 warnings and 0 errors.
  - `npm run build -w apps/api` and `npm run build -w apps/web` both passed.

## [1.4.0] — 2026-12-15

### Security and Correctness Hardening
- **Summary:** Fixes the critical findings of the December 2026 audit: missing permission checks, live updates that could not work in a browser, missing input checks, public and unlimited uploads, an escalation job that damaged finished work, and credentials in the repository. The database schema is unchanged.
- **Still Open for the Owner:** the leaked Supabase keys and database password must be replaced (`OPS-01` in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md)); this release cannot do that. `OPS-02` and `OPS-03` must be done before deploying.
- **What Changes for Clients of the API:**
  - An issue the caller may not see answers `404` on every route (`BR-ISSUE-03`).
  - Status changes must follow `BR-ISSUE-02`: `409` for a step that does not exist or a status that changed in the meantime, `403` for the wrong person. Reporters can no longer resolve or close their own issues.
  - Finished issues cannot be assigned, nor can anything be assigned to people who are inactive or not staff (`BR-ISSUE-06`).
  - Invalid input answers `400` with a message per field instead of `500`. Unknown properties are dropped, so `POST /issues` always creates an `ISSUE`.
  - Attachment links are signed and expire after an hour. Only JPEG, PNG, GIF, WebP, MP4, MOV and WebM files up to 15 MB are accepted, at most 20 per issue.
  - `POST /users` is limited to supervisors and admins, creates an account that can sign in, and returns its one-time password once.
  - Socket clients must send the token in the handshake `auth` payload. They receive events only for issues they may see, and `issue:deleted` also when an issue is reassigned away from them.
  - Every endpoint has a rate limit and answers `429` above it.
- **Backend Changes:**
  - **Permissions:** one visibility rule in `AuthorizationService` for lists, details, history, attachments, statistics and live events. Ownership checks on priority, assignment, deletion, notifications and calls. A policy for who may call whom. Deactivated accounts are refused even with a valid token.
  - **Status changes:** `issue-workflow.ts` holds every legal step. The change, its history and its audit record are written in one transaction, and only if the status is still the one that was read.
  - **Round-robin:** choosing the coordinator, moving the cursor and creating the issue are one locked transaction. A deactivated coordinator no longer restarts the rotation.
  - **Escalation:** verified issues are no longer set back to `ESCALATED`. Unassigned issues are included, and tasks follow their deadline. Alerts reach the assignee's managers; the old query read the relation the wrong way round, so issues of ordinary coordinators never escalated.
  - **Real time:** sockets are authenticated once, when they connect. Events go to rooms instead of everybody, and only after the transaction has committed. Incoming messages are validated; positions are relayed at most every 2 seconds and stored at most every 15 seconds per person.
  - **Uploads:** recognised by content, stored under generated names, and served by `FilesController` only with a valid signature.
  - **Accounts:** registration and account creation are undone completely if one half fails. Nobody except an admin can grant a role at or above their own, and the last active admin cannot be demoted. `GET /users/hierarchy` no longer returns `passwordHash`.
  - **Platform:** `app.config.ts` (security headers, allowed web origins, validation), `common/env.ts` (a startup check that names every missing setting), `GET /health` and `/health/ready`, a clean shutdown, and no tokens or e-mail addresses in the logs.
- **Frontend Changes:**
  - Live updates work: the token travels in the handshake `auth` payload, with polling as a fallback and a retry while Supabase is unavailable.
  - New, reassigned and deleted items appear and disappear live on the Dashboard, Issues, Tasks and Live Map pages, without duplicates (`upsertIssue`).
  - A refused photo, status change or priority change is shown instead of ignored, and sign-in errors say what went wrong.
  - Task deadlines are sent as an exact moment, so they no longer shift by the time-zone difference.
  - The microphone and camera are switched off when a call is declined, ended by the other side, or cancelled while the browser is still asking for permission.
  - The demo sign-in buttons, and the password they contained, are gone.
- **Removed:**
  - `migrate.js`, a one-off script that gave every migrated account the same password and once contained the service-role key.
  - `seed.ts`, `quick-seed.js` and `custom-seed.js`: they shared one guessable password, two of them deleted existing data, and none refused to run on production. The guarded `prisma/dev-seed.js` replaces them.
  - The unused Passport strategy and `DesignationsGuard`, with `bcryptjs`, `@nestjs/jwt`, `@nestjs/passport`, `passport` and `passport-jwt`.
  - A personal photo that had been committed under `apps/api/uploads/`.
- **Dependencies Added:** `helmet`, `@nestjs/throttler`, and `socket.io-client` for tests. `apps/api/package.json` now states the Node.js minimum, 22.12; older versions could not start the API before either.
- **Verification:**
  - `npm run test -w apps/api` passed 484/484 tests in 20 files (before: 23 in 4).
  - `npm run lint -w apps/api` reported nothing, and both production builds passed.
  - One-off checks with a simulated Supabase: 73/73 against a real PostgreSQL, 93/93 in Chrome, 27/27 for start-up with Render's settings.

## [Unreleased / Recent Iterations] — October 2026

### Interactive Issue Detail Modal, Full Status Stepper & Evidence Lightbox
- **Summary:** Implemented comprehensive ticket detail modal (`IssueDetailModal.tsx`) enabling coordinators, supervisors, and reporters to click any issue/task across the application to inspect complete 7-stage lifecycle progress, chronological audit trails, high-resolution attached photos via lightbox, and upload field resolution proof.
- **Frontend Changes:**
  - Created `IssueDetailModal.tsx`:
    - Full status lifecycle progress stepper (`REPORTED` -> `ASSIGNED` -> `ACCEPTED` -> `IN_PROGRESS` -> `RESOLVED` -> `VERIFIED` -> `CLOSED`) with completed checkmarks and milestone timestamps (`reportedAt`, `acceptedAt`, `startedAt`, `resolvedAt`, `verifiedAt`, `closedAt`).
    - Evidence & photo gallery with thumbnail previews, uploader attribution, file size, and upload date.
    - Fullscreen high-resolution lightbox modal allowing coordinators to inspect incident photos in detail, open in new tab, or download.
    - Field proof-of-work photo upload button (`POST /issues/:id/attachments`) enabling coordinators to upload repair confirmation photos directly from the modal.
    - Contextual quick-action status transition buttons for coordinators (Accept, Start Work, Resolve) and supervisors (Verify ✓, Close, Escalate, Reject), plus custom audit remarks input.
    - Chronological status history timeline with transition badges, actor names, designations, and remarks.
    - Integrated WebRTC call button to dial the assigned coordinator or reporter directly from the modal.
  - Wired modal up to all ticket views:
    - `issues/page.tsx`: Mobile cards and desktop table rows are clickable to open `IssueDetailModal`, with `e.stopPropagation()` on inner controls, photo count badges, and dedicated View buttons.
    - `tasks/page.tsx`: Mobile task cards and desktop rows open the modal with full status and image preview.
    - `page.tsx` (Dashboard): Clicking live map issue markers or recent escalation items opens the modal.
    - `map/page.tsx` (Live Map): Clicking active issue markers opens the modal.
  - Added `uploadIssueAttachment` and `getAttachmentUrl` utility functions to `src/lib/api.ts`.
- **Backend Changes:**
  - Enhanced `getIssueById` and `getIssues` in `IssuesService` to include `uploadedBy` user details on attachments and `changedBy` designations in status history.
  - Updated `uploadAttachment` in `IssuesService` to emit real-time `issue:updated` socket event upon successful file upload.
  - Enhanced `main.ts` and `local-storage.service.ts` with `getUploadDir` to ensure upload paths resolve consistently to `apps/api/uploads` regardless of invocation directory.
- **Verification:**
  - `npm run test -w apps/api` passed 23/23 tests.
  - `npm run lint -w apps/api` passed with 0 errors.
  - `npm run build -w apps/web` compiled with 0 errors.

### Comprehensive Website Responsive Optimization & Production Hardening
- **Summary:** Conducted repository-wide responsive hardening across all 8 routes (`/`, `/issues`, `/tasks`, `/report`, `/map`, `/team`, `/calls`, `/landing`), modals, layouts, and interactive components for all standard viewports (320px, 375px, 430px, 600px, 768px, 1024px, 1280px, 1440px, 1920px, 2560px).
- **Core Architecture & Navigation:**
  - Removed blanket `overflow-x: hidden` from body to eliminate concealment of layout defects; implemented true flex/grid responsive constraints with `min-w-0`.
  - Added fluid responsive padding to `.crypto-card` and `.glass-card` (`p-5 sm:p-6 lg:p-8`), eliminating severe content truncation on small displays.
  - Fixed `.crypto-input` bug where textareas were artificially forced to `3rem` height; supported multi-line auto-expansion (`min-h-[5.5rem]`).
  - Added complete mobile navigation architecture to `Sidebar.tsx`: sticky mobile header (< 768px) with socket connectivity status, notification trigger, user initials chip, and touch-target hamburger toggle; sliding drawer overlay with route navigation, location sharing toggle, and logout button.
  - Positioned notifications overlay adaptively across desktop (`left-64 w-80`) and mobile (`inset-x-3 sm:right-4 max-w-sm`).
- **Dashboard & Feature Pages:**
  - `page.tsx` (Dashboard): Staggered KPI grid columns (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`), fluid heading typography (`text-2xl sm:text-4xl md:text-5xl`), responsive map container height (`h-[340px] sm:h-[420px] lg:h-[500px]`), and touch-optimized side panels.
  - `issues/page.tsx` & `tasks/page.tsx`: Implemented dual-view responsive layout: desktop data table (>= 768px) with horizontal scroll containment and mobile card stack (< 768px) with accessible touch buttons (>= 44x44px), status selectors, and priority dropdowns.
  - `tasks/page.tsx` Modals: Constrained `CreateTaskModal` and `AssignTaskModal` with `max-h-[90dvh] overflow-y-auto`, responsive padding (`p-4 sm:p-6 md:p-8`), and responsive form grids (`grid-cols-1 sm:grid-cols-2`).
  - `report/page.tsx`: Fixed category radio grids, multiline textarea sizing, photo and location capture touch blocks (`min-h-[140px]`), and responsive submit button.
  - `map/page.tsx`: Added collapsible mobile telemetry legend, responsive header layout with location sharing control, and touch-accessible map markers.
  - `team/page.tsx`: Responsive grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4`) and responsive user registration modal.
  - `calls/page.tsx`: Flexible mobile height with accessible contacts scroll area.
  - `CallProvider.tsx`: Added `p-4` boundary to global WebRTC call modal to prevent screen-edge clipping on 320px devices.
  - `landing/page.tsx`: Responsive pill navigation, bento grid auto-stacking on mobile, and fluid pricing card padding.
- **Verification:**
  - Web Build: `npm run build -w apps/web` passed with 0 TypeScript/Turbopack errors (11 static pages generated).
  - API Unit Tests: `npm run test -w apps/api` passed (23/23 tests in 4 suites).
  - API Linter: `npm run lint -w apps/api` passed (0 errors).
  - All 8 application routes verified returning `200 OK`.

### Role Permissions, Automatic Issue Distribution, Task Assignment & Live Location
- **Summary:** Implemented complete 6-tier designation RBAC & hierarchy system (`Student`, `Coordinator`, `Core Member`, `Intern`, `Faculty`, `Manager`), atomic concurrency-safe round-robin cursor, task assignment permission matrix, explicit coordinator location sharing controls, and telemetry staleness detection.
- **Backend Changes:**
  - Added `AuthorizationService` enforcing task assignment, issue assignment, location viewing, and supervisor verification boundaries.
  - Added `DesignationsGuard` and `@Designations()` decorator; updated `JwtAuthGuard` to pass user designations.
  - Added `RoundRobinCursor` model to Prisma schema with atomic transaction cursor cycling and unassigned queue fallback.
  - Added `locationSharingEnabled` and `lastLocationAt` to `User` model; added `PATCH /users/me/location-sharing` and `GET /users/team-locations`.
  - Updated `RealtimeGateway` to enforce location-sharing state and reject broadcasts when sharing is disabled.
  - Added 23 unit tests across 4 test suites verifying round-robin cycling (1→2→3→1→2→3), direct assignment precedence, coordinator task restrictions, and staleness detection.
- **Frontend Changes:**
  - Created `LocationSharingControl.tsx` with start/stop toggle, browser permission handling, and real-time status.
  - Created `useCurrentUser.ts` hook with designation awareness and permission predicates (`canAssignTasks`, `canVerifyIssues`, `isCoordinator`).
  - Redesigned `tasks/page.tsx` to fix supervisor check bug, hide Create/Assign task modals from Coordinators, and scope assignees.
  - Updated `page.tsx` (Dashboard) and `map/page.tsx` (Live Map) to display role designations, hide unauthorized assignment buttons, eliminate unintended auto-tracking, and render live/stale telemetry indicators.
- **Outcome:** Full compliance with the role permission specifications and invariants across frontend and backend.

### Commit `0f3dc50`: Fix MapLibre Worker CORS Error
- **Summary:** Served MapLibre worker script locally from `/public/maplibre-worker.mjs` and configured `maplibregl.setWorkerUrl`.
- **Reason:** Prevented cross-origin errors when loading worker threads from external CDNs.
- **Affected Modules:** `apps/web/src/app/page.tsx`, `apps/web/src/app/map/page.tsx`.
- **Outcome:** Live vector map initializes without CSP or CORS console errors.

### Commit `457907a`: Fix AuthProvider Loading Hang on LocalStorage Error
- **Summary:** Added safe try/catch wrapper and finally block to `AuthProvider` initialization.
- **Reason:** Corrupted localStorage or disabled browser storage caused an infinite loading spinner.
- **Affected Modules:** `apps/web/src/components/AuthProvider.tsx`.
- **Outcome:** Clean fallback to login screen if localStorage is corrupted or inaccessible.

### Commit `8845bd1` & `a3598f9`: Fix Render Deployment & Build Scripts
- **Summary:** Updated root build scripts, tsconfig options, and `render.yaml` to run `npx prisma generate` during build.
- **Reason:** Resolved missing Prisma client types during Render cloud production builds.
- **Affected Modules:** `render.yaml`, `package.json`, `apps/api/package.json`.

### Commit `1e7b8f3`: Add Backwards Compatibility for Legacy JWT Tokens
- **Summary:** Updated JWT strategy to accept legacy and Supabase token payload formats.
- **Reason:** Prevented 401s during user migration to Supabase Auth.
- **Affected Modules:** `apps/api/src/auth/jwt.strategy.ts`.

### Commit `ac7a293` & `4562152`: Separate Tasks and Issues Dashboards with Type Filtering
- **Summary:** Implemented type-based segregation (`type=ISSUE` vs `type=TASK`) with dedicated dashboard views (`/issues` and `/tasks`).
- **Reason:** Separated operational coordinator tasks from public citizen incident reports.
- **Affected Modules:** `apps/web/src/app/issues/page.tsx`, `apps/web/src/app/tasks/page.tsx`, `apps/api/src/issues/issues.controller.ts`.

### Commit `3b02fa4`: High-Fidelity Glassmorphism Landing Page
- **Summary:** Added rich responsive marketing page at `/landing` featuring glassmorphism cards and typography.
- **Affected Modules:** `apps/web/src/app/landing/page.tsx`.

### Commit `57da76b`: Hierarchical Assignment for Managers
- **Summary:** Allowed administrators and supervisors to specify `reportingManagerId` when creating subordinates in `POST /users`.
- **Reason:** Enabled dynamic organization tree assignment.
- **Affected Modules:** `apps/api/src/users/users.controller.ts`, `apps/api/src/users/users.service.ts`.

### Commit `062e142`: Add AuditLog to Prisma Schema
- **Summary:** Added `AuditLog` entity to Prisma schema with action, entityType, entityId, actorId, oldValues, newValues.
- **Affected Modules:** `apps/api/prisma/schema.prisma`.

### Commit `ed7c77b`: Real-Time Synchronization & Escalation Engine
- **Summary:** Implemented `RealtimeGateway` with Socket.io and `@nestjs/schedule` escalation cron for overdue issues (> 2 hours).
- **Affected Modules:** `apps/api/src/realtime/`, `apps/api/src/escalation/`.
