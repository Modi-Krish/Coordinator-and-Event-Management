# Feature Catalog

This document indexes all major features implemented in the repository, linking user interface entry points, backend API endpoints, and database models.

---

## 1. Feature: Incident Reporting (`FEAT-01`)

- **Purpose:** Allows citizens and students to report localized issues (e.g. broken infrastructure, hazards) with their GPS location and an optional photo or video.
- **Allowed Roles:** `CITIZEN`, `STAFF`, `SUPERVISOR`, `ADMIN`.
- **Frontend Entry Point:** `/report` ([`apps/web/src/app/report/page.tsx`](../../apps/web/src/app/report/page.tsx)).
- **Backend Endpoints:**
  - `POST /issues` handled by [`IssuesController.reportIssue`](../../apps/api/src/issues/issues.controller.ts)
  - `POST /issues/:id/attachments` handled by [`IssuesController.uploadAttachment`](../../apps/api/src/issues/issues.controller.ts)
- **Database Entities:** `Issue` (title, description, locationLat, locationLng, category, type, status, reportedById, assignedToId), `IssueAttachment` (fileUrl, mimeType, fileSize).
- **Business Logic:**
  - If `assignedToId` is omitted, the system performs automated **round-robin coordinator assignment** (`BR-ISSUE-01`) among active `STAFF` members with the `COORDINATOR` designation.
  - If assigned, initial status is `ASSIGNED`; otherwise, initial status is `REPORTED`.
- **Side Effects:**
  - Emits `issue:new` via Socket.io to the people who may see the issue (`BR-COMMS-03`).
  - Creates an in-app `Notification` and emits `notification:new` to the assigned coordinator, or to every supervisor and admin if nobody could be assigned.
- **Validation Rules:** The API requires only a title; coordinates must be valid if sent. The web form also requires a captured GPS position (`ISSUE-25`). Attachments follow `BR-ISSUE-09`.

---

## 2. Feature: Dual Incident & Task Dashboards (`FEAT-02`)

- **Purpose:** Segregates high-level civic incidents from staff operational work orders using type-based filtering (`type=ISSUE` vs `type=TASK`).
- **Allowed Roles:**
  - `CITIZEN`: Sees only their own reported items.
  - `STAFF`: Sees items they reported or are assigned; with a `FACULTY`, `INTERN` or `CORE` designation also those of their direct reports.
  - `SUPERVISOR`, `ADMIN` and the `MANAGER` designation: Full visibility across all items.
  - The exact rule is `BR-ISSUE-03`.
- **Frontend Entry Points:**
  - `/` (Main Overview): Shows unified metrics, active ticket feeds, and live MapLibre map.
  - `/issues`: Filtered view showing `GET /issues?type=ISSUE`.
  - `/tasks`: Filtered view showing `GET /issues?type=TASK`.
- **Backend Endpoint:** `GET /issues?type={type}` handled by [`IssuesController.getIssues`](../../apps/api/src/issues/issues.controller.ts).
- **Database Entities:** `Issue`.
- **Real-Time Integration:** Listens on Socket.io events `issue:new`, `issue:updated`, and `issue:deleted` to update dashboard state reactively without page reloads. Events missed while disconnected are not repeated (`ISSUE-31`).

---

## 3. Feature: Issue Lifecycle & Verification Gate (`FEAT-03`)

- **Purpose:** Governs the status lifecycle of an issue from intake to closure with permission checks on sensitive transitions.
- **Allowed Roles:**
  - `ACCEPTED`, `IN_PROGRESS`, `RESOLVED`: the assignee or a supervisor/admin. The reporter can only reopen a resolved issue.
  - **`VERIFIED`, `CLOSED` and `REJECTED`:** restricted to `SUPERVISOR` or `ADMIN`.
  - The full table is `BR-ISSUE-02`.
- **Frontend Entry Points:** Status menus on `/issues` and `/tasks`, and the buttons in the detail window. They offer only the steps allowed by `BR-ISSUE-02`.
- **Backend Endpoint:** `PATCH /issues/:id/status` handled by [`IssuesController.updateStatus`](../../apps/api/src/issues/issues.controller.ts).
- **Database Entities:** `Issue`, `IssueStatusHistory`.
- **State Progression:** the usual path is `REPORTED -> ASSIGNED -> ACCEPTED -> IN_PROGRESS -> RESOLVED -> VERIFIED -> CLOSED`. [`WORKFLOWS.md`](WORKFLOWS.md) shows the other steps.
- **Business Invariants:**
  - Attempting to set `status = VERIFIED` without `SUPERVISOR` or `ADMIN` role throws `403 Forbidden`.
  - A step that does not exist, or a status somebody else changed in the meantime, answers `409 Conflict`.
  - Setting `ACCEPTED` records `acceptedAt = now()`.
  - Setting `RESOLVED` records `resolvedAt = now()`.
  - Setting `CLOSED` records `closedAt = now()`.
  - Emits `issue:updated` to the people who may see the issue.

---

## 4. Feature: Live GIS Map & Personnel Tracking (`FEAT-04`)

- **Purpose:** Displays live incident markers and real-time field staff GPS locations.
- **Allowed Roles:** Everyone sees the markers of the issues they may see. Live staff positions go only to the person's direct managers, supervisors, admins and the `MANAGER` designation (`BR-COMMS-01`).
- **Frontend Entry Points:**
  - `/` (Dashboard map)
  - `/map` (Full-page map with layer filters)
  - The "share my location" control in the sidebar and on `/map`
- **Map Engine:** MapLibre GL v6 with `react-map-gl`, utilizing a local web worker at `/maplibre-worker.mjs` to avoid cross-origin restrictions. The worker is copied from the installed package before every `dev` and `build`.
- **WebSocket Events:**
  - Client sends `location:update` `{ lat, lng, accuracy }`.
  - Handled by [`RealtimeGateway.handleLocationUpdate`](../../apps/api/src/realtime/realtime.gateway.ts).
  - Emits `location:update` to `managers_of:<userId>` and `all_locations`, only while the sender has location sharing turned on.
- **Database Entities:** `LocationHistory` (stores historical breadcrumbs).

---

## 5. Feature: Automated 30-Minute SLA Escalation Engine (`FEAT-05`)

- **Purpose:** Automatically escalates neglected or stalled incidents to managerial oversight.
- **Mechanism:** Background cron job running via NestJS `@Cron(CronExpression.EVERY_30_MINUTES)`.
- **Backend File:** [`EscalationService.handleIssueEscalations`](../../apps/api/src/escalation/escalation.service.ts).
- **Escalation Rules:**
  - Evaluates issues created > 2 hours ago and tasks whose deadline has passed, whether assigned or not (`BR-ESCALATE-01`).
  - Only `REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED` and `IN_PROGRESS` items are escalated; finished work is never touched.
  - A notification (`type = 'ESCALATION'`) goes to the assignee's direct managers, or to all supervisors and admins if there are none (`BR-ESCALATE-02`).
  - An `issue:updated` event goes to the people who may see the issue.

---

## 6. Feature: WebRTC Voice & Video Communications (`FEAT-06`)

- **Purpose:** Encrypted peer-to-peer audio and video calls between coordinators, field workers, and managers.
- **Current State:** Working. Calls between two strict networks need a TURN relay (`ISSUE-04`).
- **Who May Call Whom:** `BR-COMMS-02`.
- **Frontend Entry Points:**
  - `/calls` ([`apps/web/src/app/calls/page.tsx`](../../apps/web/src/app/calls/page.tsx))
  - Call action buttons in the `/team` directory.
- **Components:** [`CallProvider.tsx`](../../apps/web/src/components/CallProvider.tsx).
- **Backend Endpoints & Handlers:**
  - `GET /calls/contacts`: The people the user may call; fills the contact list on `/calls`.
  - `POST /calls/initiate`: Creates a call record and notifies target over WS.
  - `PATCH /calls/:id/status`: Updates call status (`ACCEPTED`, `REJECTED`, `ENDED`, `MISSED`).
  - `GET /calls`: Retrieves call history.
  - The web app does not use the last three endpoints yet, so there is no call history; calls themselves use the socket events.
  - WebSocket Events: `call:signal` (SDP/ICE candidate relay), `call:accept`, `call:reject`, `call:handled`.
- **Database Entities:** `Call` (initiatedById, recipientId, callType, status, startedAt, endedAt, durationSeconds).

---

## 7. Feature: Team Hierarchy & Subordinate Management (`FEAT-07`)

- **Purpose:** Supports organizational structuring, viewing direct reports, and allocating staff members under specific faculty/supervisors.
- **Frontend Entry Point:** `/team` ([`apps/web/src/app/team/page.tsx`](../../apps/web/src/app/team/page.tsx)).
- **Backend Endpoints:**
  - `GET /users/team`: Returns accessible team members.
  - `GET /users/hierarchy`: Returns the caller's direct reports and, for each of them, their own direct reports. Not used by the web app yet.
  - `POST /users`: Creates the sign-in identity, the profile and the `DIRECT_REPORT` entry in `UserRelationship`, and returns a one-time password once (`BR-AUTH-04`).
- **Database Entities:** `User`, `Department`, `UserRelationship`.
- **Permission Rules:**
  - `ADMIN`, `SUPERVISOR` and the `MANAGER` designation see all team members. Everyone else sees only their direct subordinates.
  - Only `SUPERVISOR` and `ADMIN` can create users. The Team page shows the one-time password once.
  - `ADMIN` can specify `reportingManagerId` when provisioning users to attach subordinates to other managers.

---

## 8. Feature: Interactive Ticket Detail Modal, Full Status Stepper & Evidence Lightbox (`FEAT-08`)

- **Purpose:** Enables coordinators, supervisors, staff, and citizens to click any issue/task to inspect full lifecycle status milestones, chronological state transition audit trails, attached photographic evidence, and upload resolution proof.
- **Frontend Entry Points:**
  - Clicking any issue card or table row on `/issues` ([`apps/web/src/app/issues/page.tsx`](../../apps/web/src/app/issues/page.tsx))
  - Clicking any task card or table row on `/tasks` ([`apps/web/src/app/tasks/page.tsx`](../../apps/web/src/app/tasks/page.tsx))
  - Clicking active issue pins or recent escalation items on the overview dashboard ([`apps/web/src/app/page.tsx`](../../apps/web/src/app/page.tsx))
  - Clicking issue pins on the live map ([`apps/web/src/app/map/page.tsx`](../../apps/web/src/app/map/page.tsx))
- **Key Component:** [`IssueDetailModal.tsx`](../../apps/web/src/components/IssueDetailModal.tsx).
- **Core Capabilities:**
  - **Full Status Pipeline Stepper:** Step-by-step progress indicator mapping `REPORTED` -> `ASSIGNED` -> `ACCEPTED` -> `IN_PROGRESS` -> `RESOLVED` -> `VERIFIED` -> `CLOSED` with recorded milestone timestamps (`reportedAt`, `acceptedAt`, `startedAt`, `resolvedAt`, `verifiedAt`, `closedAt`).
  - **Evidence & Photo Gallery:** Previews all attached photos with formatted file size, upload timestamp, and uploader attribution.
  - **Fullscreen High-Resolution Lightbox:** Modal zoom preview allowing coordinators to inspect incident photos in detail, open in new tab, or download.
  - **Field Resolution Proof Upload:** Field coordinators and authorized personnel can upload photo proof of resolution via `POST /issues/:id/attachments` directly from the detail modal.
  - **Quick Status Transitions:** Quick action buttons (Accept, Start Work, Mark Resolved for coordinators; Verify, Close, Escalate, Reject for supervisors).
  - **Audit History Trail:** Chronological timeline showing state transitions, actor names, designations, and remarks.
  - **Integrated WebRTC Link:** One-click call to the assigned coordinator or reporter, if the calling policy allows it.

---

## 9. Feature: Team Radio (`FEAT-09`)

- **Purpose:** Talk to everybody on the same frequency, like a walkie-talkie.
- **Allowed Roles:** `STAFF`, `SUPERVISOR`, `ADMIN` (`BR-COMMS-05`).
- **Frontend Entry Points:** `/radio` ([`apps/web/src/app/radio/page.tsx`](../../apps/web/src/app/radio/page.tsx)), and the radio bar on every other page while the radio is on.
- **Components:** [`RadioProvider.tsx`](../../apps/web/src/components/RadioProvider.tsx), [`RadioTalkButton.tsx`](../../apps/web/src/components/RadioTalkButton.tsx), [`RadioBar.tsx`](../../apps/web/src/components/RadioBar.tsx).
- **Backend:** [`RadioGateway`](../../apps/api/src/realtime/radio.gateway.ts), socket events `radio:*`. No endpoints and no database entities.
- **Limits:** `ISSUE-32`.
