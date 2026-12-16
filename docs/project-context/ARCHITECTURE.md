# System Architecture

## 1. High-Level Architectural Overview

The system is architected as a **monorepo-decoupled client-server application**, utilizing an event-driven and RESTful hybrid architecture. 

- **Frontend (`apps/web`):** Next.js 16 App Router application functioning as a rich Single Page Application (SPA). Provides real-time interactive mapping, WebRTC media streaming, and dynamic dashboard views.
- **Backend (`apps/api`):** NestJS 12 enterprise framework providing typed controllers, domain services, WebSocket gateways, and background scheduled tasks.
- **Data & Auth Tier:** PostgreSQL hosted via Supabase, managed using Prisma ORM. Supabase GoTrue Auth handles identity creation and authentication sessions, while Prisma models business data, relationships, and audit logs.

```mermaid
graph TB
    subgraph Client Tier [Frontend - apps/web]
        Browser[User Browser / Next.js 16]
        MapLibre[MapLibre GL Map]
        WebRTC[WebRTC Media Engine]
        SocketClient[Socket.io Client]
    end

    subgraph Service Tier [Backend - apps/api]
        NestAPI[NestJS HTTP Controllers]
        WSGateway[Socket.io RealtimeGateway]
        EscalationCron[Escalation Engine / Cron]
        PrismaService[Prisma Client ORM]
        StorageSvc[Storage and signed file links]
    end

    subgraph Persistence & Identity [External Services]
        SupabaseAuth[Supabase Auth / GoTrue]
        Postgres[(PostgreSQL Database)]
        LocalUploads[(Local disk, UPLOAD_DIR)]
        STUN[Google STUN Servers]
    end

    Browser -->|HTTP REST Requests| NestAPI
    Browser -->|Bi-directional Events| WSGateway
    WebRTC <-->|STUN Candidate Discovery| STUN
    WebRTC <-->|Peer-to-Peer Audio/Video| WebRTC

    NestAPI -->|Admin User Auth & Token Verification| SupabaseAuth
    NestAPI -->|Read / Write Business Models| PrismaService
    NestAPI -->|Save and serve attachment files| StorageSvc

    StorageSvc -->|Persist to disk| LocalUploads
    PrismaService -->|Pooled / Direct SQL Queries| Postgres
    EscalationCron -->|Inspect Overdue Issues| PrismaService
    EscalationCron -->|Emit Realtime Alert| WSGateway
```

---

## 2. Major Backend Modules (`apps/api/src`)

| Module | Primary Responsibility | Key Files |
| :--- | :--- | :--- |
| **`AuthModule`** | Registration and sign-in through Supabase, per-request token check and profile loading, and every "may this user …?" rule (visibility, assignment, location, calling). Supabase issues the tokens; the API never does. | `auth.controller.ts`, `auth.service.ts`, `guards/jwt-auth.guard.ts`, `authorization.service.ts` |
| **`CommonModule`** | The single Supabase admin client, environment validation, rate-limit guard, DTO helpers. | `common/supabase-admin.service.ts`, `common/env.ts`, `common/app-throttler.guard.ts` |
| **`IssuesModule`** | Issue CRUD, round-robin auto-assignment, status state machine, attachment uploads, deletion. | `issues.controller.ts`, `issues.service.ts`, `issue-workflow.ts` (legal transitions), `issue-presenter.ts` (response shape) |
| **`RealtimeModule`** | Socket.io gateway, handshake authentication, room subscriptions (section 4), location relay, WebRTC signaling. | `realtime.gateway.ts`, `payloads.ts`, `ws-auth.guard.ts` |
| **`EscalationModule`** | Scheduled cron job running every 30 mins; escalates issues still open after 2 hours and tasks past their deadline to the assignee's managers, or to supervisors and admins when there are none. | `escalation.service.ts` |
| **`UsersModule`** | User profile queries, hierarchical team listing (`getMyTeam`), reporting chain management. | `users.controller.ts`, `users.service.ts` |
| **`CallsModule`** | Call state persistence (`Call` table), call initiation logging, call history queries. | `calls.controller.ts`, `calls.service.ts` |
| **`NotificationsModule`**| Creation and persistence of notifications; triggers instant WebSocket push. | `notifications.controller.ts`, `notifications.service.ts` |
| **`StorageModule`** | File storage behind `IStorageService` (local disk, or a private Supabase bucket on Render), content checks on upload, signed and expiring download links. | `storage.interface.ts`, `local-storage.service.ts`, `upload-validation.ts`, `attachment-url.service.ts`, `files.controller.ts` |
| **`PrismaModule`** | Global database connection manager wrapping PrismaClient. | `prisma.service.ts` |

`main.ts` validates the environment, then `app.config.ts` applies what every request goes through: security headers (helmet), the CORS allow-list, proxy trust and the global validation pipe. Tests use the same `app.config.ts`, so they exercise the real setup.

---

## 3. Request & Data Lifecycle

### 3.1 Authentication & Token Validation Flow

```mermaid
sequenceDiagram
    autonumber
    actor User as Citizen / Coordinator
    participant Web as Next.js Web App
    participant API as NestJS AuthController
    participant Supa as Supabase Auth
    participant DB as Prisma / Postgres

    User->>Web: Submits Email & Password
    Web->>API: POST /auth/login { email, password }
    API->>Supa: signInWithPassword({ email, password })
    Supa-->>API: Returns session { access_token, user_id }
    API->>DB: prisma.user.findUnique({ id: authData.user.id })
    DB-->>API: Returns user record with roles & designations
    API-->>Web: Returns { access_token, user: { id, email, roles, designations } }
    Web->>Web: Saves access_token & user to localStorage
    Web->>API: Subsequent requests include Bearer Header
    API->>Supa: JwtAuthGuard checks the token: auth.getUser(token)
    API->>DB: Loads roles, designations and isActive for the request
```

### 3.2 Issue Reporting & Auto Round-Robin Dispatch Flow

```mermaid
sequenceDiagram
    autonumber
    actor Citizen as Citizen (Student)
    participant Web as Next.js Web App
    participant IssuesSvc as IssuesService
    participant DB as Prisma / Postgres
    participant WS as RealtimeGateway
    actor Coord as Assigned Coordinator

    Citizen->>Web: Captures GPS location & enters issue details
    Web->>IssuesSvc: POST /issues { title, description, category, priority, locationLat, locationLng }
    IssuesSvc->>DB: Begins a transaction and takes the round-robin lock
    IssuesSvc->>DB: Reads active STAFF with designation COORDINATOR, and the cursor
    DB-->>IssuesSvc: [Coord1, Coord2, Coord3], last assigned was Coord1
    IssuesSvc->>DB: Moves the cursor to Coord2, writes issue, history and audit rows, commits
    IssuesSvc->>DB: Creates notification for Coord2
    IssuesSvc->>WS: notification:new to user:Coord2
    IssuesSvc->>WS: issue:new to the people who may see the issue
    WS-->>Coord: Live Toast / Notification received
```

---

## 4. Real-Time WebSocket Room Architecture

Clients connect to Socket.io at `ws://<API_URL>` and pass the access token in the handshake payload (`auth: { token }`), because a browser cannot set headers on a WebSocket. The `RealtimeGateway` verifies the token once via Supabase Auth, loads the profile and joins the socket into these rooms:

1. **`user:<userId>`:** Direct unicast room for private notifications (`notification:new`), incoming call rings (`call:incoming`), and WebRTC signals (`call:signal`).
2. **`role:<role>`:** Group broadcast room based on the user's role array (e.g. `role:STAFF`, `role:SUPERVISOR`).
3. **`designation:<name>`:** The same for designations (e.g. `designation:MANAGER`).
4. **`managers_of:<subordinateId>`:** Dynamic hierarchical room. When a manager connects, the gateway queries their subordinates and joins the manager into each subordinate's tracking room. Location updates emitted by a subordinate are routed directly to this room.
5. **`all_locations`:** Supervisors, administrators and the `MANAGER` designation receive every shared position here (`BR-COMMS-01`).

Nothing is sent to every connected client. Issue events go to the rooms of the people who may see the issue (`BR-COMMS-03`), after the database transaction has committed.

---

## 5. WebRTC Peer-to-Peer Signaling Flow

Voice and video run browser to browser over WebRTC; the server only relays the signalling. The rules are in `BR-COMMS-02`; the browser side is [`CallProvider.tsx`](../../apps/web/src/components/CallProvider.tsx) and [`webrtc.ts`](../../apps/web/src/lib/webrtc.ts).

1. **Initiate Call:** Caller clicks "Call" on a team member; the web client creates a `callId` that every later message carries. The web client goes straight to step 2. The API can also log calls (`POST /calls/initiate`, which sends `call:incoming` to the recipient), but the web client does not use that yet.
2. **Signaling Exchange:**
   - Caller creates an `RTCPeerConnection` with Google STUN servers (`stun:stun.l.google.com:19302`) and, if configured, a TURN relay.
   - Client emits `call:signal` with the SDP Offer via Socket.io.
   - Server checks that the two people may call each other (`BR-COMMS-02`) and relays the signal to `user:<targetUserId>`.
   - Callee accepts (`call:accept`), creates an answer SDP, and returns it via `call:signal`.
3. **ICE Candidate Traversal:** Both browsers send their `candidate` packets over Socket.io until a direct connection is established. Candidates that arrive before the description they belong to are kept until it is there.
4. **Call Termination:** Declining or hanging up sends `call:reject` with a reason; both browsers then release the microphone and camera. Duration and final state are stored in the `Call` table only for calls logged through the REST API.

---

### 5.1 Team Radio

The radio does not use WebRTC. The browser records in an AudioWorklet, compresses the sound and sends it over the existing Socket.IO connection; `RadioGateway` passes each packet on to everybody in the room `radio:<frequency>`. This costs server traffic, but works wherever the app works and needs no TURN relay. The player keeps a reserve of 0.15 to 0.5 s against uneven networks and skips sound that has piled up. See `BR-COMMS-05` and ADR-009.

---

## 6. Known Architectural Constraints

1. **Single Node WebSocket Gateway:** Socket.io currently runs in-memory without a Redis adapter (`@socket.io/redis-adapter`). Multiple backend instances would require Redis pub/sub, and a shared store for the radio channels.
2. **No TURN Relay Configured:** Calls between two strict networks do not connect until one is (`ISSUE-04`).
3. **File Storage:** Render's free plan wipes the local disk on every restart, so attachments go to a private Supabase bucket there. Setting `UPLOAD_DIR` switches back to disk and is safe only with a persistent disk.
4. **Token Check on Every Request:** each REST call asks Supabase to validate the token (`ISSUE-07`).
