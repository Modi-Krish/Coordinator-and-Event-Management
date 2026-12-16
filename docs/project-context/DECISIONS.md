# Architecture Decision Records (ADRs)

This document records the architectural and design decisions established in this repository.

---

## ADR-001: Monorepo Organization using npm Workspaces

- **Date:** October 2026
- **Status:** Accepted
- **Context:** The system requires tight coordination between a NestJS backend and a Next.js frontend sharing data structures, deployment workflows, and development tooling.
- **Decision:** Use native npm workspaces configured in root `package.json` (`apps/*`, `packages/*`), orchestrated by `concurrently` for root development.
- **Alternatives Considered:** Turborepo, Nx, separate Git repositories.
- **Consequences:** Lightweight setup without heavy build orchestrator overhead. Build commands use `--workspaces --if-present`.
- **Affected Modules:** Root, `apps/api`, `apps/web`.

---

## ADR-002: Dual-Tier Identity Strategy (Supabase Auth + Local Prisma Profile)

- **Date:** October 2026
- **Status:** Accepted
- **Context:** Secure password hashing, MFA, and token issuance are complex and risk-prone to manage entirely in-house, but rich relational models (roles, designations, team hierarchy) are required for domain logic.
- **Decision:** Delegate authentication and password validation to Supabase GoTrue Auth. Store the public user profile, roles, and hierarchy in the PostgreSQL `User` table keyed by the Supabase UUID (`authData.user.id`). Validate sessions via Passport JWT strategy against `SUPABASE_JWT_SECRET`.
- **Alternatives Considered:** Full custom bcrypt + JWT in NestJS, NextAuth.js.
- **Amended 2026-12-15:** the Passport strategy was never actually used for requests and has been removed. `JwtAuthGuard` asks Supabase to validate each token (`auth.getUser`) and then loads the profile, so deactivating an account takes effect on the next request. Local verification with the project's public keys is planned to remove that round trip (`ISSUE-07`).
- **Consequences:** Eliminates password storage vulnerabilities; requires synchronization between Supabase user creation and PostgreSQL public profile creation (if the profile cannot be written, the new Supabase user is removed again).
- **Affected Modules:** `AuthModule`, `UsersModule`.

---

## ADR-003: Hybrid Event-Driven Communication with Socket.io

- **Date:** October 2026
- **Status:** Accepted
- **Context:** The platform requires instant notification delivery, live GPS tracking, and low-latency WebRTC signaling alongside traditional CRUD operations.
- **Decision:** Implement Socket.io via `@nestjs/websockets` and `@nestjs/platform-socket.io`. Restrict HTTP controllers to CRUD mutations and trigger WebSocket broadcasts (`issue:new`, `issue:updated`, `location:update`) within domain service methods.
- **Amended 2026-12-15:** events are sent only to the rooms of people who may see the data, and only after the transaction has committed; the original global broadcast sent every issue to every client. Browsers authenticate through the handshake `auth` payload.
- **Alternatives Considered:** Server-Sent Events (SSE), standard WebSocket (`ws`), polling.
- **Consequences:** Provides out-of-the-box room routing (`user:*`, `role:*`, `managers_of:*`), automatic reconnects, and seamless WebRTC signaling transport.
- **Affected Modules:** `RealtimeModule`, `IssuesModule`, `CallsModule`, `NotificationsModule`.

---

## ADR-004: Automated Round-Robin Coordinator Dispatch

- **Date:** October 2026
- **Status:** Accepted
- **Context:** Citizen reports often arrive without prior knowledge of which coordinator is on duty, causing tickets to languish in unassigned queues.
- **Decision:** Automatically dispatch newly reported issues (`type === 'ISSUE'`) to active `STAFF` members holding the `COORDINATOR` designation using round-robin sequence based on the last assigned issue.
- **Amended 2026-12-15:** the order comes from the `RoundRobinCursor` row, not from the last issue. Picking the coordinator, moving the cursor and creating the issue happen in one transaction under a PostgreSQL advisory lock, so simultaneous reports are spread evenly (30 at once on 3 coordinators gave 10 each).
- **Alternatives Considered:** Manual manager dispatch, geographic nearest-neighbor dispatch.
- **Consequences:** Instant task assignment without managerial bottlenecks; equal workload distribution across field staff.
- **Affected Modules:** `IssuesModule`.

---

## ADR-005: Local MapLibre Worker to Eliminate Edge CDN CORS Latency

- **Date:** October 2026
- **Status:** Accepted
- **Context:** MapLibre GL web workers loaded from external unpkg/cdnjs CDNs trigger strict browser CORS errors and security blocks on certain networks and environments.
- **Decision:** Host the MapLibre web worker directly in the Next.js public directory (`/public/maplibre-worker.mjs`) and configure `maplibregl.setWorkerUrl("/maplibre-worker.mjs")`.
- **Alternatives Considered:** Data URL worker inlining, external CDN proxy.
- **Consequences:** Zero external network dependency for worker scripts, 100% reliable local and production map initialization.
- **Affected Modules:** `apps/web/src/app/page.tsx`, `apps/web/src/app/map/page.tsx`.

---

## ADR-006: Local Storage Service Abstraction with Factory Provider

- **Date:** October 2026
- **Status:** Accepted
- **Context:** The platform needs file attachment storage for issue photos. Local disk storage is easiest for development and free-tier single-node deployments, but cloud storage is required for horizontal scaling.
- **Decision:** Define an abstract interface `IStorageService` and inject it using a DI token `STORAGE_SERVICE`. Provide `LocalStorageService` saving to `/uploads` as the default implementation.
- **Amended 2026-12-15:** files are no longer served from a public folder; see ADR-008. The folder can be set with `UPLOAD_DIR`.
- **Amended 2026-12-16:** there is a second implementation, `SupabaseStorageService` (private bucket), used by default on Render because the free plan empties its disk on every restart. `RoutingStorageService` picks the one that applies.
- **Alternatives Considered:** Tightly binding Multer disk storage in controller routes.
- **Consequences:** Allows hot-swapping to an S3 or Google Cloud Storage provider without altering any service logic in `IssuesService`.
- **Affected Modules:** `StorageModule`, `IssuesModule`.

---

## ADR-007: One Rule for Who Sees an Issue, One Table for How It Moves

- **Date:** December 2026
- **Status:** Accepted
- **Context:** the list, detail, history, upload and realtime code each had their own idea of who may see an issue, or none, so any signed-in user could read any issue by its id. Status changes were unrestricted except for `VERIFIED`, so a reporter could close their own issue and skip verification.
- **Decision:** `AuthorizationService.getIssueVisibilityFilter` is the only visibility rule. Every read and write goes through it, and the socket audience mirrors it. An issue someone may not see answers `404`, the same as one that does not exist, so ids reveal nothing. `issue-workflow.ts` holds the only table of legal status changes and who may make them. Each change is written only if the status is still the one that was checked.
- **Alternatives Considered:** per-endpoint checks (how the gaps arose), `403` for invisible issues (confirms that the id exists), PostgreSQL row-level security (the API connects with one privileged role).
- **Consequences:** a new endpoint is safe if it uses the filter. Any change to the rule must also be made in `RealtimeGateway.issueAudience`.
- **Affected Modules:** `AuthModule`, `IssuesModule`, `RealtimeModule`.

---

## ADR-008: Attachments Through Signed, Expiring Links

- **Date:** December 2026
- **Status:** Accepted
- **Context:** evidence photos were publicly readable by anyone who had the address, forever. An `<img>` tag cannot send an `Authorization` header, so simply requiring sign-in would have broken the photos.
- **Decision:** the API adds an expiry time and an HMAC signature to each attachment link when it returns an issue to someone who may see it. `GET /uploads/…` serves the file only with a valid signature (one hour by default). Uploads are accepted by their content, not their name, and stored under a generated name.
- **Alternatives Considered:** cookie sessions, downloading every image with `fetch`, S3 presigned URLs (the same idea; they will replace this when `PLAN-01` is built).
- **Consequences:** links stop working after an hour and the page must reload the issue to get new ones. Anyone who is given a link can open it until it expires. Production needs `UPLOAD_URL_SECRET`.
- **Affected Modules:** `StorageModule`, `IssuesModule`.

---

## ADR-009: The Team Radio Goes Through the API, Not Through WebRTC

- **Date:** December 2026
- **Status:** Accepted
- **Context:** Staff need to talk to everybody at once, also on mobile data, without an account at a TURN provider.
- **Decision:** Send compressed sound over the existing Socket.IO connection and let the API pass it on. One person talks at a time. IMA ADPCM is used because it is about 100 lines of code and needs nothing from the browser.
- **Alternatives Considered:** A WebRTC connection between every two people (fails on strict networks without TURN, and the speaker would upload once per listener). A media server such as mediasoup or LiveKit (better sound and less delay, but a separate server with open UDP ports, which the current host does not offer as far as known). Opus (a third of the traffic, but not every browser can encode it).
- **Consequences:** No extra service or cost beyond traffic; works with one API instance only (`ISSUE-12`); the sound passes through the server; sound over TCP can stutter on bad networks.
- **Affected Modules:** `RealtimeModule`; `RadioProvider` in the web app.
