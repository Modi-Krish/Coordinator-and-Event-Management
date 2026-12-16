# Testing & Operations Guide

## 1. Local Development Setup

### 1.1 Prerequisites
- Node.js: 22.12 or newer. Older versions stop at startup with `ERR_REQUIRE_ESM`, because NestJS 12 ships ES modules only.
- npm: >= 10.x
- PostgreSQL database instance (or Supabase project)

### 1.2 Initial Setup
```bash
# 1. Install root and workspace dependencies
npm install

# 2. Copy .env.example to apps/api/.env and fill it in (section 2.1)
#    Create apps/web/.env.local with NEXT_PUBLIC_API_URL (section 2.2)

# 3. Generate Prisma client
npx prisma generate --schema=apps/api/prisma/schema.prisma

# 4. Start development servers concurrently (NestJS API on 3001, Next.js Web on 3000)
npm run dev
```

The running API also runs the escalation job every 30 minutes (`BR-ESCALATE-01`), so starting it with production settings changes production data.

---

## 2. Environment Variables Catalog

> **CRITICAL SECURITY RULE:** Never commit or hardcode actual credentials, JWT secrets, or DB passwords. Only reference variable names.

### 2.1 Backend (`apps/api/.env`)

The API checks these at startup and, if any are missing or invalid, exits with one message naming all of them.

| Variable Name | Purpose | Example / Format |
| :--- | :--- | :--- |
| `DATABASE_URL` | **Required.** PostgreSQL pooled connection string for runtime queries | `postgresql://user:pass@host:6543/postgres?pgbouncer=true` |
| `DIRECT_URL` | Direct PostgreSQL connection string, used only by Prisma CLI commands | `postgresql://user:pass@host:5432/postgres` |
| `NEXT_PUBLIC_SUPABASE_URL` | **Required.** Supabase project URL | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | **Required.** Privileged Supabase key: token checks and account creation | Server-only key |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Recommended. Used for sign-in; without it sign-in uses the service-role key | Client-safe key |
| `WEB_ORIGIN` | **Required in production.** Web origins allowed to call the API, comma-separated; `*` is refused. Development default: localhost port 3000 | `https://app.example.com` |
| `UPLOAD_URL_SECRET` | **Required in production.** Signs attachment links | At least 32 random characters |
| `STORAGE_DRIVER` | `local` (disk) or `supabase` (private bucket). Default: `supabase` if `SUPABASE_STORAGE_BUCKET` is set, or on Render without `UPLOAD_DIR`; otherwise `local` | `supabase` |
| `SUPABASE_STORAGE_BUCKET` | Name of the bucket, created at startup if missing (default `issue-attachments`). It must not be public | `issue-attachments` |
| `UPLOAD_DIR` | Where attachments are stored on disk (default `apps/api/uploads`). On Render, set it only with a persistent disk | `/var/data/uploads` |
| `UPLOAD_MAX_BYTES` | Largest accepted file (default 15 MB) | `15728640` |
| `UPLOAD_URL_TTL_SECONDS` | How long an attachment link works (default 1 hour) | `3600` |
| `TRUST_PROXY` | Number of proxies in front of the API, for correct client IPs (default 1 in production, otherwise 0) | `1` |
| `NODE_ENV` | `production` turns on the production requirements. Render always counts as production | `production` |
| `PORT` | API listen port (defaults to 3001 if omitted) | `3001` |

`JWT_SECRET` and `SUPABASE_JWT_SECRET` are no longer used for authentication. `JWT_SECRET` still works as a fallback for `UPLOAD_URL_SECRET`.

### 2.2 Frontend (`apps/web/.env.local`)

| Variable Name | Purpose | Example / Format |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_API_URL` | Base URL of the NestJS backend API. Read when the web app is **built**, so rebuild after changing it | `http://localhost:3001` |
| `NEXT_PUBLIC_TURN_URL` | Optional TURN relay for calls between strict networks (`ISSUE-04`); several addresses separated by commas | `turn:turn.example.com:3478` |
| `NEXT_PUBLIC_TURN_USERNAME`, `NEXT_PUBLIC_TURN_CREDENTIAL` | Account at the TURN provider | Set a usage limit there |
| `NEXT_PUBLIC_ICE_SERVERS` | Instead of the above: a JSON list of WebRTC `iceServers` | `[{"urls":"stun:stun.example.com:3478"}]` |

Everything that starts with `NEXT_PUBLIC_` becomes part of the web app and can be read by anybody who opens it.

The web app never talks to Supabase directly.

---

## 3. Testing Commands

### 3.1 Unit Testing (Vitest)
Tests reside alongside source files (e.g. `apps/api/src/app.controller.spec.ts`). They replace the database and Supabase with fakes, so they need no settings and touch no real data.
```bash
# Run API unit test suite once
npm run test -w apps/api

# Run Vitest in watch mode during development
npm run test:watch -w apps/api

# Run tests with code coverage report
npm run test:cov -w apps/api
```

### 3.2 End-to-End Testing
**Do not run `npm run test:e2e`.** The old suite in `apps/api/test/` creates accounts and issues in whatever project `.env` points to and never removes them (`ISSUE-13`). A replacement that uses a throwaway database is planned.

### 3.3 Linting & Code Quality
```bash
# Run type-aware Oxlint on API
npm run lint -w apps/api

# Run Prettier code formatting
npm run format -w apps/api
```

---

## 4. Database Operations & Seeding

```bash
# Push schema changes to a DEVELOPMENT database. This changes the database in .env at once
# and leaves no migration to review or undo (ISSUE-06): never point it at production.
npx prisma db push --schema=apps/api/prisma/schema.prisma

# Generate updated Prisma client after schema edit
npx prisma generate --schema=apps/api/prisma/schema.prisma

# Add example accounts to a DEVELOPMENT project (Supabase and database).
# Only adds what is missing, prints each new password once, refuses to run in production.
npm run seed -w apps/api -- --yes
```

---

## 5. Production Build & Deployment (Render Blueprint)

The API is configured for deployment on the Render cloud platform via [`render.yaml`](../../render.yaml):

- **Service Type:** Web Service (Node.js runtime, Free tier)
- **Build Command:**
  ```bash
  npm install && npx prisma generate --schema=apps/api/prisma/schema.prisma && npm run build -w apps/api
  ```
- **Start Command:**
  ```bash
  npm run start:prod -w apps/api
  ```
- **Health Check:** Render calls `/health`, which does not touch the database. `/health/ready` also checks the database.
- **Settings:** `WEB_ORIGIN` must be set by hand before the first deploy of 1.4.0 (`OPS-03`). `render.yaml` generates `UPLOAD_URL_SECRET` if Render manages the service from that file; otherwise set it by hand too.
- **Node Version:** the root `package.json` sets none, so Render uses its default from when the service was created (24.21.0 for October 2026). A `NODE_VERSION` variable overrides that; it must be 22.12 or newer.
- **Attachments:** kept in a private Supabase bucket, because the free plan wipes the disk on every deploy and restart. The API prepares the bucket at startup. Do not set `UPLOAD_DIR` without a persistent disk: it switches back to the disk.
- **Web app:** it is not part of `render.yaml`. Deploy it together with the API, with `NEXT_PUBLIC_API_URL` set during the build.

### "Exited with status 1"

The API exits with status 1 when it cannot start. The free plan stops an idle service and starts it again on the next request, so this can happen long after a successful deploy. The last lines of the log before the exit name the cause:

| Log line | Cause | What to do |
| :--- | :--- | :--- |
| `Database connection failed: …`<br>(before 1.4.0: `PrismaClientInitializationError: …`) | The database cannot be reached, or the user or password in `DATABASE_URL` is wrong | Check in the Supabase dashboard that the project is running: free projects are paused after about a week of low activity. Then check `DATABASE_URL` |
| `Invalid environment configuration: …`<br>(before 1.4.0: `FATAL ERROR: … is not defined`, `supabaseUrl is required`, `supabaseKey is required`) | A setting is missing or invalid | Set the variables named in the message |
| `ERR_REQUIRE_ESM` | Node.js is older than 22.12 | Raise or remove `NODE_VERSION` |

Losing the database while the API is running does not stop it: requests fail until the database is back.
