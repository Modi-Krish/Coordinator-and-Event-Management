# Current Repository State

**Verification Date:** December 15, 2026  
**Git Branch:** `main`, commit `5909c5a` plus the 1.4.1 changes  
**Latest Verification:** 492 passing tests (Vitest, 21 files), 0 lint findings (Oxlint), API and web production builds passing.

---

## 1. Operational Status

- **Automated Tests:** `npm run test -w apps/api` passes 492/492 tests in 21 files. They use fakes for the database and Supabase, so they need no settings.
- **Linter Status:** `npm run lint -w apps/api` reports nothing. The web app's own lint still reports 74 older errors (77 before 1.4.0), mostly `any` types.
- **Builds:** both production builds pass. The API also builds and starts in a clean copy with Render's commands on Node.js 22.12, 24.21 and 26.
- **One-off checks of 1.4.0** (the scripts are not in the repository):

| Check | Result |
| :--- | :--- |
| API against a throwaway PostgreSQL: permissions, status rules, 30 simultaneous reports, uploads, escalation, sockets | 73 of 73 |
| Web app in Chrome against the real API and a throwaway PostgreSQL: sign-in, live updates, photos, tasks, calls, all pages for three kinds of user | 93 of 93 |
| API start-up with Render's settings, including losing the database and getting it back | 27 of 27 |

- **Not tested yet:** the real Supabase project and its connection pooler. Supabase was simulated in every check above.
- **Deployment:** 1.4.0 is not deployed. `OPS-01` to `OPS-03` in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) come first.

---

## 2. Implemented Capabilities Snapshot

| Capability | Status | Notes |
| :--- | :--- | :--- |
| **Sign-in** | Working | Supabase checks the token on every request; deactivated accounts are refused at once. `POST /auth/refresh` and automatic client renewal keep sessions active past 1 hour. |
| **Accounts** | Partial | The API can register, create and re-role users, and the Team page displays the one-time password on creation. There is no sign-up page, password reset or deactivation (`ISSUE-10`). |
| **Who Sees Which Issue** | Working | One rule for lists, details, files, statistics and live events (`BR-ISSUE-03`). |
| **Status Rules & Verification Gate** | Working | Only legal steps, only by the right person (`BR-ISSUE-02`). The menus can still offer a step the API refuses (`ISSUE-24`). |
| **Round-Robin Assignment** | Working | Stays even when many reports arrive at once (`BR-ISSUE-01`). |
| **Assignment Rules for Issues and Tasks** | Working | Six designations, limited to direct reports below supervisor level (`BR-ISSUE-06`). |
| **Escalation of Overdue Work** | Working | Issues after 2 hours, tasks after their deadline (`BR-ESCALATE-01`, `BR-ESCALATE-02`). |
| **Photos and Videos** | Working | Checked by content, private, opened through expiring signed links (`BR-ISSUE-09`). `RoutingStorageService` automatically uses private Supabase Storage on Render (`RENDER=true` without `UPLOAD_DIR`) so uploads survive restarts. |
| **Live Updates** | Working | Sent only to the people who may see the issue (`BR-COMMS-03`). Dashboard and Live Map reload on reconnect (`ISSUE-31` remains for `/issues` and `/tasks`). |
| **Notifications** | Working | In open browser tabs only (`PLAN-03`). |
| **Issue Detail Window** | Working | Status steps, photos with full-screen view, proof upload, history. |
| **Responsive Layout** | Working | Tables on desktop, cards on mobile, 320–2560 px. |
| **Location Sharing** | Working | API stores and relays positions; `LocationSharingControl` resumes GPS watching after reloads and keeps mounted controls in sync. |
| **Dashboard Map** | Working | Shows open issues and staff loaded from `/users/locations` plus live socket updates. |
| **Live Map Page** | Working | Uses MapLibre GL, fetches `/users/locations` with coordinates, handles `locationSharingEnabled`, and includes layer filters. |
| **Calls** | Working (STUN) | Ringing, audio, video, mute/camera toggles, and busy rejection work over WebRTC (`ISSUE-04`: TURN relay still needed for restrictive NATs; `/calls` REST history not wired in UI yet). |
| **Team Page** | Working | Displays roles and designations, supports search and role filtering, lets `ADMIN`/`SUPERVISOR` add users, and displays the one-time `temporaryPassword`. |
| **Dashboard Figures** | Working | Uses `GET /issues/stats/dashboard` for open/in-progress/resolved/critical/escalated counts and `/users/locations` for live operator statuses. |
| **API Protection** | Working | Input checks, rate limits, security headers, allowed web origins, settings checked at startup, health endpoints. |
| **Audit Log** | Working | For issue and account changes; there is no screen to read it (`PLAN-02`). |

---

## 3. Active Blockers & Known Issues

Details are in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md).

1. **Leaked credentials, to be replaced now:** the Supabase keys and the database password are in the git history (`OPS-01`).
2. **Owner actions before deploying:** find out whether accounts with the old shared passwords exist on production (`OPS-02`), set `WEB_ORIGIN` on the API host (`OPS-03`).
3. **High-severity issues:** no migrations or indexes (`ISSUE-06`), a Supabase call on every request (`ISSUE-07`), incomplete account management (`ISSUE-10`), the dangerous old e2e suite (`ISSUE-13`).

---

## 4. Next Recommended Actions

1. Check tokens locally instead of asking Supabase each time (`ISSUE-07`).
2. Add database migrations, indexes and delete rules, then pagination (`ISSUE-06`, `ISSUE-11`).
3. Add account management: sign-up, password reset, deactivation (`ISSUE-10`).
4. Add a managed TURN relay for calls on restrictive NATs (`ISSUE-04`).
5. Replace the old e2e suite with database and browser tests that run in CI (`ISSUE-13`, `ISSUE-30`).
