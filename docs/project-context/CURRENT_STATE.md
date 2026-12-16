# Current Repository State

**Verification Date:** December 16, 2026  
**Git Branch:** `main`, commit `480e549` (1.5.0). The history was rewritten on 2026-12-16, so older commit numbers in these documents no longer exist.  
**Latest Verification:** 549 passing tests (Vitest, 22 files), 0 lint findings (Oxlint), API and web production builds passing.

---

## 1. Operational Status

- **Automated Tests:** `npm run test -w apps/api` passes 549/549 tests in 22 files. They use fakes for the database and Supabase, so they need no settings.
- **Linter Status:** `npm run lint -w apps/api` reports nothing. The web app's own lint still reports 69 older errors, mostly `any` types.
- **Builds:** both production builds pass. The API also builds and starts in a clean copy with Render's commands on Node.js 22.12, 24.21 and 26.
- **One-off checks** (the scripts are not in the repository):

| Check | Result |
| :--- | :--- |
| 1.5.0: everything of 1.4.2 again, and the team radio with four people on two frequencies, in Chrome | 137 of 137 |
| 1.4.2: calls, live map, Team page, dashboard figures, session and photos in Chrome, against the real API and a throwaway PostgreSQL | 85 of 85 |
| 1.4.0: API against a throwaway PostgreSQL: permissions, status rules, 30 simultaneous reports, uploads, escalation, sockets | 73 of 73 |
| 1.4.0: web app in Chrome against the real API and a throwaway PostgreSQL: sign-in, live updates, photos, tasks, calls, all pages for three kinds of user | 93 of 93 |
| 1.4.0: API start-up with Render's settings, including losing the database and getting it back | 27 of 27 |

- **Not tested yet:** the real Supabase project (sign-in, storage, connection pooler), which was simulated in every check above; a real TURN relay; real phones and mobile networks; Safari and Firefox.
- **Deployment:** the API runs 1.5.0 on Render since 2026-12-16. 1.5.1 (a refused Supabase key is `503`, not `401`) is not deployed yet. The web app's host has not been checked. `OPS-01` and `OPS-02` in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) are still open.

---

## 2. Implemented Capabilities Snapshot

| Capability | Status | Notes |
| :--- | :--- | :--- |
| **Sign-in** | Working | Supabase checks the token on every request; deactivated accounts are refused at once. The web app renews the session by itself, in several tabs at once and through short outages (`ISSUE-08`). |
| **Accounts** | Partial | The API can register, create and re-role users, and the Team page displays the one-time password on creation. There is no sign-up page, password reset or deactivation (`ISSUE-10`). |
| **Who Sees Which Issue** | Working | One rule for lists, details, files, statistics and live events (`BR-ISSUE-03`). |
| **Status Rules & Verification Gate** | Working | Only legal steps, only by the right person (`BR-ISSUE-02`). Issues, Tasks, and `IssueDetailModal` menus show only valid next transitions. |
| **Round-Robin Assignment** | Working | Stays even when many reports arrive at once (`BR-ISSUE-01`). |
| **Assignment Rules for Issues and Tasks** | Working | Six designations, limited to direct reports below supervisor level (`BR-ISSUE-06`). |
| **Escalation of Overdue Work** | Working | Issues after 2 hours, tasks after their deadline (`BR-ESCALATE-01`, `BR-ESCALATE-02`). |
| **Photos and Videos** | Working | Checked by content, private, opened through expiring signed links. On Render they are kept in a private Supabase bucket and survive restarts (`BR-ISSUE-09`). |
| **Live Updates** | Working | Sent only to the people who may see the issue (`BR-COMMS-03`). All main pages reload on reconnect. |
| **Notifications** | Working | In open browser tabs only (`PLAN-03`). |
| **Issue Detail Window** | Working | Status steps, photos with full-screen view, proof upload, history. |
| **Responsive Layout** | Working | Tables on desktop, cards on mobile, 320–2560 px. |
| **Location Sharing** | Working | Keeps running across pages and reloads, on the device where it was switched on. Positions are sent only while the web app is open. |
| **Dashboard Map** | Working | Open issues, and the staff whose position the user may see. |
| **Live Map Page** | Working | Real map with live and stale staff, open issues and layer filters. |
| **Calls** | Working, except between strict networks | Sound, picture, busy, missed, declined and offline calls. Two strict networks (mobile data, company firewalls) need a TURN relay (`ISSUE-04`). No call history in the web app. |
| **Team Radio** | Working | Everybody on the same frequency hears whoever holds the talk button (`BR-COMMS-05`). Needs no TURN relay. Works only while the app is open (`ISSUE-32`). |
| **Team Page** | Working | Supervisors and admins add users and see the one-time password once; search and role filter. New users cannot change that password yet (`ISSUE-10`). |
| **Dashboard Figures** | Working | Counted by the API under the same visibility rule as the lists; definitions in [`API_REFERENCE.md`](API_REFERENCE.md). |
| **API Protection** | Working | Input checks, rate limits, security headers, allowed web origins, settings checked at startup, health endpoints. |
| **Audit Log** | Working | For issue and account changes; there is no screen to read it (`PLAN-02`). |

---

## 3. Active Blockers & Known Issues

Details are in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md).

1. **Leaked credentials, to be replaced now:** the Supabase keys and the database password were public in the git history until 2026-12-16 (`OPS-01`).
2. **Owner actions before deploying:** find out whether accounts with the old shared passwords exist on production (`OPS-02`), set `WEB_ORIGIN` on the API host (`OPS-03`).
3. **High-severity issues:** no migrations or indexes (`ISSUE-06`), a Supabase call on every request (`ISSUE-07`), incomplete account management (`ISSUE-10`), the dangerous old e2e suite (`ISSUE-13`).

---

## 4. Next Recommended Actions

1. Check tokens locally instead of asking Supabase each time (`ISSUE-07`).
2. Add database migrations, indexes and delete rules, then pagination (`ISSUE-06`, `ISSUE-11`).
3. Add account management: sign-up, password reset, deactivation (`ISSUE-10`).
4. Get an account with a TURN provider and set `NEXT_PUBLIC_TURN_*` (`ISSUE-04`).
5. Replace the old e2e suite with database and browser tests that run in CI (`ISSUE-13`, `ISSUE-30`).
