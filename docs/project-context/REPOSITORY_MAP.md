# Repository Map & Directory Structure

## 1. Monorepo Root Layout

```
realtime-coordinator-system/
├── .env                               # Optional local settings (never committed)
├── .env.example                       # Template for apps/api/.env and apps/web/.env.local
├── .gitignore                         # Root git ignore specification
├── AGENTS.md                          # Persistent operating guidelines for AI coding agents
├── package.json                       # Root workspace definition (npm workspaces)
├── package-lock.json                  # Root npm lockfile
├── pnpm-lock.yaml                     # Unused second lockfile (ISSUE-30)
├── render.yaml                        # Render Cloud deployment blueprint (Free tier node web service)
├── apps/
│   ├── api/                           # NestJS 12 Backend Application
│   └── web/                           # Next.js 16 App Router Frontend Application
└── docs/
    └── project-context/               # Persistent Engineering Knowledge System
```

---

## 2. Backend Workspace: `apps/api/`

```
apps/api/
├── .env                               # Local settings (never committed; template: root .env.example)
├── .oxlintrc.json                     # Oxlint linter rules configuration
├── .prettierrc                        # Prettier code formatting rules
├── nest-cli.json                      # NestJS CLI build tool configuration
├── package.json                       # API package dependencies and run scripts
├── tsconfig.json                      # TypeScript compiler configuration
├── tsconfig.build.json                # Production build tsconfig
├── vitest.config.ts                   # Test configuration (src/**/*.spec.ts)
├── vitest.setup.ts                    # Silences log output during tests
├── vitest.config.e2e.ts               # Configuration of the old e2e suite (do not run it, ISSUE-13)
├── uploads/                           # Stored attachments (gitignored; move it with UPLOAD_DIR)
│
├── prisma/
│   ├── schema.prisma                  # Complete PostgreSQL Prisma schema definition
│   └── dev-seed.js                    # Development seed: adds missing example accounts, deletes nothing
│
├── test/                              # Old e2e suite: writes to the project in .env (ISSUE-13)
│   ├── app.e2e-spec.ts
│   └── security-workflow.e2e-spec.ts
│
└── src/
    ├── main.ts                        # Entry point: checks the environment, starts and stops the API
    ├── app.config.ts                  # Security headers, CORS, proxy trust, global validation
    ├── app.module.ts                  # Root dependency injection container
    ├── app.controller.ts              # GET /, GET /health, GET /health/ready
    ├── app.service.ts                 # Root service
    ├── http-security.spec.ts          # Whole HTTP pipeline: auth, validation, rate limits, uploads
    │
    ├── common/                        # Shared building blocks
    │   ├── common.module.ts           # Provides the Supabase client to every module
    │   ├── env.ts                     # All settings, their defaults and the startup check
    │   ├── supabase-admin.service.ts  # The only Supabase client
    │   ├── app-throttler.guard.ts     # Rate limits per user or IP
    │   ├── bearer.ts                  # Reads the token from a header
    │   ├── designations.ts            # Known designations and who may grant them
    │   ├── prisma-errors.ts           # Recognises a duplicate-value error
    │   └── transforms.ts              # Text clean-up for request classes
    │
    ├── auth/                          # Authentication & Security Module
    │   ├── auth.module.ts             # Auth dependency injection
    │   ├── auth.controller.ts         # POST /auth/register, POST /auth/login
    │   ├── auth.service.ts            # Registration and sign-in through Supabase
    │   ├── auth-user.ts               # Shape of the signed-in user
    │   ├── authorization.service.ts   # Who may see, update, assign, locate and call whom
    │   ├── dto/                       # login.dto.ts, register.dto.ts
    │   ├── decorators/                # @CurrentUser(), @Roles(...)
    │   └── guards/
    │       ├── jwt-auth.guard.ts      # Token check, profile, isActive
    │       └── roles.guard.ts         # RBAC role verification guard
    │
    ├── issues/                        # Core Incident & Task Management
    │   ├── issues.module.ts           # Issues module definition
    │   ├── issues.controller.ts       # REST endpoints for issues & attachments
    │   ├── issues.service.ts          # Round-robin, assignment, status, attachments, deletion
    │   ├── issue-workflow.ts          # Legal status changes and who may make them
    │   ├── issue-presenter.ts         # Response shape, signed attachment links
    │   └── dto/                       # report-issue.dto.ts, issue-actions.dto.ts
    │
    ├── users/                         # User Hierarchy & Team Module
    │   ├── users.module.ts            # Users module definition
    │   ├── users.controller.ts        # Team, hierarchy, locations, account creation, roles
    │   ├── users.service.ts           # Hierarchy queries & user creation logic
    │   └── dto/                       # users.dto.ts
    │
    ├── calls/                         # Call records (REST; not used by the web app yet)
    │   ├── calls.module.ts            # Calls module definition
    │   ├── calls.controller.ts        # POST /calls/initiate, PATCH /calls/:id/status, GET /calls
    │   ├── calls.service.ts           # Call records, calling policy, legal call states
    │   └── dto/                       # calls.dto.ts
    │
    ├── notifications/                 # In-App Notifications
    │   ├── notifications.module.ts    # Notifications module definition
    │   ├── notifications.controller.ts# GET /notifications, PATCH /notifications/:id/read
    │   └── notifications.service.ts   # Notification creation & real-time WS push
    │
    ├── escalation/                    # Background Escalation Engine
    │   ├── escalation.module.ts       # Escalation module definition
    │   └── escalation.service.ts      # 30-min cron job for overdue issues and tasks
    │
    ├── realtime/                      # WebSocket & WebRTC Gateway
    │   ├── realtime.module.ts         # Realtime module definition
    │   ├── realtime.gateway.ts        # Handshake auth, rooms, event audiences, signaling
    │   ├── radio.gateway.ts           # Team radio: channels, whose turn it is, relayed sound
    │   ├── gateway-options.ts         # Server options shared by both gateways
    │   ├── payloads.ts                # Checks incoming socket messages
    │   ├── ws-auth.guard.ts           # Refuses messages without a verified user
    │   └── realtime.integration.spec.ts # Gateway tested over a real socket connection
    │
    ├── storage/                       # File Storage
    │   ├── storage.module.ts          # Storage module definition
    │   ├── storage.interface.ts       # IStorageService contract & token
    │   ├── local-storage.service.ts   # Local filesystem storage implementation
    │   ├── upload-validation.ts       # Size limit, file types recognised by content
    │   ├── attachment-url.service.ts  # Signed, expiring links
    │   └── files.controller.ts        # GET /uploads/issues/:issueId/:filename
    │
    └── prisma/                        # Database Service Provider
        ├── prisma.module.ts           # Prisma module definition
        └── prisma.service.ts          # Global PrismaClient lifecycle provider
```

Unit tests (`*.spec.ts`) sit next to the file they test and are left out of the tree, except the two that cover a whole layer.

---

## 3. Frontend Workspace: `apps/web/`

```
apps/web/
├── .env.local                         # Local frontend setting: NEXT_PUBLIC_API_URL
├── eslint.config.mjs                  # ESLint flat config
├── next.config.ts                     # Next.js 16 compiler options
├── package.json                       # Frontend dependencies and scripts
├── postcss.config.mjs                 # PostCSS Tailwind CSS v4 processor
├── tsconfig.json                      # TypeScript configuration
├── public/                            # Static assets
│   ├── maplibre-worker.mjs            # Local MapLibre web worker (copied by the script below, do not edit)
│   ├── maplibre-gl-shared.mjs         # Part of the same worker
│   └── radio-audio.js                 # Recording and playback of the team radio (AudioWorklet)
├── scripts/
│   └── copy-map-worker.mjs            # Runs before "dev" and "build"
│
└── src/
    ├── app/                           # Next.js App Router Structure
    │   ├── layout.tsx                 # Root layout (Auth, Socket, Location, Call, Radio providers, Sidebar)
    │   ├── loading.tsx                # Global loading fallback indicator
    │   ├── globals.css                # Global stylesheet, custom glassmorphism & crypto theme
    │   ├── page.tsx                   # Main Dashboard: Incident metrics & interactive map
    │   ├── issues/
    │   │   └── page.tsx               # Dedicated Issues Management dashboard (type=ISSUE)
    │   ├── tasks/
    │   │   └── page.tsx               # Dedicated Tasks Management dashboard (type=TASK)
    │   ├── report/
    │   │   └── page.tsx               # Citizen incident reporting form with Geolocation & photo
    │   ├── team/
    │   │   └── page.tsx               # Team member directory, direct reports, add user modal
    │   ├── calls/
    │   │   └── page.tsx               # Contact list and dialer (no call history yet)
    │   ├── radio/
    │   │   └── page.tsx               # Team radio
    │   ├── map/
    │   │   └── page.tsx               # Live map: staff positions and open issues
    │   └── landing/
    │       └── page.tsx               # High-fidelity glassmorphism marketing & showcase page
    │
    ├── components/                    # Reusable Client Components
    │   ├── AuthProvider.tsx           # Authentication state, sign-in form
    │   ├── IssueDetailModal.tsx       # Issue details, status steps, photos, history
    │   ├── LocationSharingControl.tsx # Button and status for sharing the user's position
    │   ├── LocationSharingProvider.tsx # Reads GPS and sends the user's position
    │   ├── RadioProvider.tsx          # Team radio: state, talking, listening
    │   ├── RadioTalkButton.tsx        # Hold-to-talk button
    │   ├── RadioBar.tsx               # The radio on all other pages
    │   ├── Sidebar.tsx                # Primary navigation sidebar & live notification drawer
    │   ├── SocketProvider.tsx         # Socket.io client connection and state wrapper
    │   └── CallProvider.tsx           # WebRTC peer connection manager, audio/video modal
    │
    └── lib/                           # Utility & API Libraries
        ├── api.ts                     # fetchAPI wrapper, attachment upload and links
        ├── issueList.ts               # Adds or replaces an issue in a list on live events
        ├── issueWorkflow.ts           # Status steps offered in menus (mirrors BR-ISSUE-02)
        ├── useCurrentUser.ts          # Signed-in user and role checks (display only)
        ├── radioAudio.ts              # Microphone and loudspeaker of the radio
        ├── radioCodec.ts              # Compresses the sound (IMA ADPCM)
        ├── useStaffLocations.ts       # Staff positions for the dashboard and the map
        ├── webrtc.ts                  # STUN/TURN settings, microphone and camera, ringtone
        └── utils.ts                   # Styling utilities (clsx, tailwind-merge)
```

---

## 4. Generated and Ignored Directories

The following directories are generated at build time and must not be edited or indexed for logic:
- `node_modules/`: Package dependencies.
- `apps/api/dist/`: Compiled NestJS JavaScript output.
- `apps/web/.next/`: Compiled Next.js output and static caches.
- `apps/api/uploads/`: Uploaded user images and attachments.
