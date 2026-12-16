# File Ownership & Responsibility Map

This document maps engineering responsibilities directly to the implementing source code files, enabling instant, single-file retrieval for future development tasks without full-repository scanning.

---

## 1. Backend Modules (`apps/api/`)

| Responsibility Area | Primary Implementation Files | Supporting Files / References |
| :--- | :--- | :--- |
| **HTTP Bootstrap & Setup** | [`src/main.ts`](../../apps/api/src/main.ts), [`src/app.config.ts`](../../apps/api/src/app.config.ts) | Startup and shutdown; security headers, CORS allow-list, proxy trust, global validation |
| **Environment Settings** | [`src/common/env.ts`](../../apps/api/src/common/env.ts) | Every setting the API reads, its default, and the check at startup |
| **Health Endpoints** | [`src/app.controller.ts`](../../apps/api/src/app.controller.ts) | `GET /health`, `GET /health/ready` |
| **Dependency Injection Container** | [`src/app.module.ts`](../../apps/api/src/app.module.ts) | Root module importing all feature modules |
| **Database Connection & Client** | [`src/prisma/prisma.service.ts`](../../apps/api/src/prisma/prisma.service.ts) | PrismaClient lifecycle hooks (`$connect`, `$disconnect`) |
| **Database Schema & Models** | [`prisma/schema.prisma`](../../apps/api/prisma/schema.prisma) | PostgreSQL definitions, relationships, enums |
| **Authentication & Registration** | [`src/auth/auth.service.ts`](../../apps/api/src/auth/auth.service.ts) | Supabase GoTrue Auth registration & login |
| **Auth Routing & Endpoints** | [`src/auth/auth.controller.ts`](../../apps/api/src/auth/auth.controller.ts) | `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh` |
| **Supabase Access** | [`src/common/supabase-admin.service.ts`](../../apps/api/src/common/supabase-admin.service.ts) | The only Supabase client: token check, sign-in, session refresh, creating/removing identities, private storage bucket operations |
| **Auth & RBAC Guards** | [`src/auth/guards/jwt-auth.guard.ts`](../../apps/api/src/auth/guards/jwt-auth.guard.ts) | Token check, profile and `isActive`; `@Roles()` in [`roles.guard.ts`](../../apps/api/src/auth/guards/roles.guard.ts) |
| **Permission Rules** | [`src/auth/authorization.service.ts`](../../apps/api/src/auth/authorization.service.ts) | Who may see, update, assign, locate and call whom |
| **Request Validation** | `src/**/dto/*.dto.ts` | One class per request body or query |
| **Rate Limits** | [`src/common/app-throttler.guard.ts`](../../apps/api/src/common/app-throttler.guard.ts) | Per user, otherwise per IP; limits are set with `@Throttle` in the controllers |
| **Issue Business Logic & Dispatch**| [`src/issues/issues.service.ts`](../../apps/api/src/issues/issues.service.ts) | Round-robin, assignment, priority, attachments, deletion, statistics |
| **Status State Machine** | [`src/issues/issue-workflow.ts`](../../apps/api/src/issues/issue-workflow.ts) | Legal status changes, who may make them, milestone timestamps |
| **Issue Response Shape** | [`src/issues/issue-presenter.ts`](../../apps/api/src/issues/issue-presenter.ts) | Which fields leave the API; adds signed attachment links |
| **Issue HTTP Endpoints** | [`src/issues/issues.controller.ts`](../../apps/api/src/issues/issues.controller.ts) | CRUD endpoints, file attachment upload, deletion |
| **Real-Time Gateway & Sockets** | [`src/realtime/realtime.gateway.ts`](../../apps/api/src/realtime/realtime.gateway.ts) | Handshake token check, rooms, who receives which event, location relay, WebRTC signaling. Incoming messages are checked in [`payloads.ts`](../../apps/api/src/realtime/payloads.ts) |
| **Team Radio (server)** | [`src/realtime/radio.gateway.ts`](../../apps/api/src/realtime/radio.gateway.ts) | Who is on which frequency, who may talk, passing on the sound. Both gateways share [`gateway-options.ts`](../../apps/api/src/realtime/gateway-options.ts) |
| **WebSocket Auth Guard** | [`src/realtime/ws-auth.guard.ts`](../../apps/api/src/realtime/ws-auth.guard.ts) | Refuses messages from a socket without a verified user |
| **SLA Escalation Engine** | [`src/escalation/escalation.service.ts`](../../apps/api/src/escalation/escalation.service.ts) | 30-min cron job for issues open over 2 hours and tasks past their deadline |
| **User Hierarchy & Team Logic** | [`src/users/users.service.ts`](../../apps/api/src/users/users.service.ts) | Team and hierarchy queries, account creation, roles, stored locations |
| **User HTTP Endpoints** | [`src/users/users.controller.ts`](../../apps/api/src/users/users.controller.ts) | `GET /users/team`, `/hierarchy`, `/locations`, `/:id/location`; `POST /users`; `PATCH /users/me/location-sharing`, `/:id/roles` |
| **Call State Tracking** | [`src/calls/calls.service.ts`](../../apps/api/src/calls/calls.service.ts) | Call contacts (used by `/calls`); initiating calls, updating status, call logs (not used by the web app yet) |
| **Notifications Service** | [`src/notifications/notifications.service.ts`](../../apps/api/src/notifications/notifications.service.ts) | Notification persistence & WebSocket emission |
| **File Storage Service** | [`src/storage/routing-storage.service.ts`](../../apps/api/src/storage/routing-storage.service.ts), [`local-storage.service.ts`](../../apps/api/src/storage/local-storage.service.ts), [`supabase-storage.service.ts`](../../apps/api/src/storage/supabase-storage.service.ts) | Routes uploads/deletes/signed reads between local disk (`UPLOAD_DIR`) and private Supabase Storage (`SUPABASE_STORAGE_BUCKET`, auto-enabled on Render) |
| **Upload Checks** | [`src/storage/upload-validation.ts`](../../apps/api/src/storage/upload-validation.ts) | Size limit; recognises allowed files by their content |
| **Signed Attachment Links** | [`src/storage/attachment-url.service.ts`](../../apps/api/src/storage/attachment-url.service.ts) | Creates and checks expiring links; [`files.controller.ts`](../../apps/api/src/storage/files.controller.ts) serves `GET /uploads/…` |
| **Development Seed** | [`prisma/dev-seed.js`](../../apps/api/prisma/dev-seed.js) | Example organisation with random passwords; refuses to run in production |

---

## 2. Frontend Features & Views (`apps/web/`)

| User Interface View | Primary Page File | Key Components & Hooks Used |
| :--- | :--- | :--- |
| **Main Overview Dashboard** | [`src/app/page.tsx`](../../apps/web/src/app/page.tsx) | Live metric cards, MapLibre GL map, active ticket stream |
| **Issues Dashboard (`type=ISSUE`)**| [`src/app/issues/page.tsx`](../../apps/web/src/app/issues/page.tsx) | Card list, search, status progress, deletion |
| **Tasks Dashboard (`type=TASK`)** | [`src/app/tasks/page.tsx`](../../apps/web/src/app/tasks/page.tsx) | Card list, search, status progress, task execution |
| **Incident Reporting Form** | [`src/app/report/page.tsx`](../../apps/web/src/app/report/page.tsx) | HTML5 Geolocation capture, title/description, photo upload |
| **Live Interactive GIS Map** | [`src/app/map/page.tsx`](../../apps/web/src/app/map/page.tsx) | MapLibre GL map displaying live/stale staff positions from `/users/locations` and open issues with layer filters |
| **Team Directory & Hierarchy** | [`src/app/team/page.tsx`](../../apps/web/src/app/team/page.tsx) | Staff directory, role/search filtering, call buttons, user creation modal (`ADMIN`/`SUPERVISOR`) with one-time password display |
| **WebRTC Communications Panel**| [`src/app/calls/page.tsx`](../../apps/web/src/app/calls/page.tsx) | Contact search, call dialer (no call history yet) |
| **Team Radio** | [`src/app/radio/page.tsx`](../../apps/web/src/app/radio/page.tsx) | Dial, talk button, who is tuned in, frequencies in use |
| **Glassmorphism Landing Page** | [`src/app/landing/page.tsx`](../../apps/web/src/app/landing/page.tsx) | Showcase landing page with glassmorphism components |
| **Global Layout & Providers** | [`src/app/layout.tsx`](../../apps/web/src/app/layout.tsx) | AuthProvider, SocketProvider, LocationSharingProvider, CallProvider, RadioProvider, Sidebar, RadioBar |

---

## 3. Shared Context & Client Providers (`apps/web/src/components/`)

| Provider Component | Implementation File | Responsibility |
| :--- | :--- | :--- |
| **`AuthProvider`** | [`AuthProvider.tsx`](../../apps/web/src/components/AuthProvider.tsx) | Sign-in form, renewal of the session before it expires, following other tabs |
| **`SocketProvider`** | [`SocketProvider.tsx`](../../apps/web/src/components/SocketProvider.tsx) | Socket.io connection lifecycle, reconnection handling |
| **`CallProvider`** | [`CallProvider.tsx`](../../apps/web/src/components/CallProvider.tsx) | One call from ringing to hang-up: peer connection, media streams, call window |
| **`RadioProvider`** | [`RadioProvider.tsx`](../../apps/web/src/components/RadioProvider.tsx) | State of the radio, pressing and letting go, reconnecting, screen lock. [`RadioTalkButton.tsx`](../../apps/web/src/components/RadioTalkButton.tsx) and [`RadioBar.tsx`](../../apps/web/src/components/RadioBar.tsx) display it |
| **`LocationSharingProvider`** | [`LocationSharingProvider.tsx`](../../apps/web/src/components/LocationSharingProvider.tsx) | The only place that reads GPS and sends the user's own position |
| **`LocationSharingControl`** | [`LocationSharingControl.tsx`](../../apps/web/src/components/LocationSharingControl.tsx) | Button and status text for the provider; holds no state of its own |
| **`Sidebar`** | [`Sidebar.tsx`](../../apps/web/src/components/Sidebar.tsx) | Navigation links, user profile pill, notification drawer |
| **`IssueDetailModal`** | [`IssueDetailModal.tsx`](../../apps/web/src/components/IssueDetailModal.tsx) | Interactive ticket detail modal with status lifecycle stepper, image evidence gallery, high-res lightbox, and proof upload |

---

## 4. Client Utilities (`apps/web/src/lib/`)

| Utility | File | Responsibility |
| :--- | :--- | :--- |
| **`fetchAPI`** | [`src/lib/api.ts`](../../apps/web/src/lib/api.ts) | Fetch wrapper with Bearer token header injection; session renewal shared between tabs; also `uploadIssueAttachment` and `getAttachmentUrl` |
| **`useStaffLocations`** | [`src/lib/useStaffLocations.ts`](../../apps/web/src/lib/useStaffLocations.ts) | Staff positions for the dashboard and `/map`: first load, live updates, stale after 5 minutes |
| **WebRTC helpers** | [`src/lib/webrtc.ts`](../../apps/web/src/lib/webrtc.ts) | STUN/TURN settings, opening microphone and camera, readable media errors, ringtone |
| **Radio sound** | [`src/lib/radioAudio.ts`](../../apps/web/src/lib/radioAudio.ts) | Microphone and loudspeaker; [`radioCodec.ts`](../../apps/web/src/lib/radioCodec.ts) compresses, [`public/radio-audio.js`](../../apps/web/public/radio-audio.js) runs on the audio thread |
| **Map worker copy** | [`scripts/copy-map-worker.mjs`](../../apps/web/scripts/copy-map-worker.mjs) | Copies the MapLibre worker into `public/` before `dev` and `build` |
| **`upsertIssue`** | [`src/lib/issueList.ts`](../../apps/web/src/lib/issueList.ts) | Adds or replaces an issue in a list when a live event arrives |
| **`getAllowedStatusOptions`** | [`src/lib/issueWorkflow.ts`](../../apps/web/src/lib/issueWorkflow.ts) | Computes legal next status transitions (`BR-ISSUE-02` / `BR-ISSUE-04`) for Issues, Tasks, and `IssueDetailModal` |
| **`useCurrentUser`** | [`src/lib/useCurrentUser.ts`](../../apps/web/src/lib/useCurrentUser.ts) | The signed-in user and role checks, for display only; the API enforces the rules |
| **`cn` / classNames** | [`src/lib/utils.ts`](../../apps/web/src/lib/utils.ts) | Tailwind class merging (`clsx` + `tailwind-merge`) |
