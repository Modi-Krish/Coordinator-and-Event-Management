import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Central, side-effect-free environment accessors.
 *
 * Everything reads `process.env` at call time (never at import time) so tests
 * and `dotenv` loading order cannot change behaviour. Only variable NAMES are
 * ever put into error or log messages — never values.
 */
type Env = NodeJS.ProcessEnv;

const DEV_WEB_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'];
const DEFAULT_UPLOAD_MAX_BYTES = 15 * 1024 * 1024;
const DEFAULT_UPLOAD_URL_TTL_SECONDS = 60 * 60;
const DEFAULT_SUPABASE_STORAGE_BUCKET = 'issue-attachments';
const MIN_SECRET_LENGTH = 32;

export type StorageDriver = 'local' | 'supabase';

/** Variables the API cannot run without. */
export const REQUIRED_ENV = [
  'DATABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const;

/**
 * Render always sets `RENDER=true`, even when `NODE_ENV` is left unset. Treating
 * it as production means the hardening (required WEB_ORIGIN, trusted proxy hop
 * for per-IP rate limits, mandatory upload secret) can never silently switch
 * off on the hosted service.
 */
export function isProduction(env: Env = process.env): boolean {
  return env.NODE_ENV === 'production' || env.RENDER === 'true';
}

function parseList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// ─── CORS / Socket.io origins ────────────────────────────────────────────────

/**
 * Explicit browser origins allowed to call the API (REST CORS and Socket.io).
 * `*` is never honoured. In production there is no default: WEB_ORIGIN is
 * required (see {@link checkEnvironment}).
 */
export function getWebOrigins(env: Env = process.env): string[] {
  const configured = parseList(env.WEB_ORIGIN).filter((o) => o !== '*');
  if (configured.length > 0) return configured;
  return isProduction(env) ? [] : DEV_WEB_ORIGINS;
}

/** Requests without an Origin header (curl, server-to-server) are not CORS requests. */
export function isAllowedOrigin(origin: string | undefined, env: Env = process.env): boolean {
  if (!origin) return true;
  return getWebOrigins(env).includes(origin.replace(/\/+$/, ''));
}

// ─── Reverse proxy ───────────────────────────────────────────────────────────

/** Number of proxy hops to trust for `req.ip` (needed for per-IP rate limits). */
export function getTrustProxyHops(env: Env = process.env): number {
  const raw = env.TRUST_PROXY;
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0 && n <= 10) return n;
  }
  return isProduction(env) ? 1 : 0;
}

// ─── Uploads ─────────────────────────────────────────────────────────────────

export function getUploadMaxBytes(env: Env = process.env): number {
  return positiveInt(env.UPLOAD_MAX_BYTES, DEFAULT_UPLOAD_MAX_BYTES);
}

export function getUploadUrlTtlSeconds(env: Env = process.env): number {
  return positiveInt(env.UPLOAD_URL_TTL_SECONDS, DEFAULT_UPLOAD_URL_TTL_SECONDS);
}

/**
 * Selects where uploaded attachments are stored. On Render's free plan
 * (`RENDER=true` with no persistent `UPLOAD_DIR`), local disk is wiped on
 * every restart, so Supabase Storage is used automatically unless overridden.
 */
export function getStorageDriver(env: Env = process.env): StorageDriver {
  const explicit = env.STORAGE_DRIVER?.trim().toLowerCase();
  if (explicit === 'local' || explicit === 'supabase') return explicit;
  if (env.SUPABASE_STORAGE_BUCKET?.trim()) return 'supabase';
  if (env.RENDER === 'true' && !env.UPLOAD_DIR?.trim()) return 'supabase';
  return 'local';
}

export function getSupabaseStorageBucket(env: Env = process.env): string {
  return env.SUPABASE_STORAGE_BUCKET?.trim() || DEFAULT_SUPABASE_STORAGE_BUCKET;
}

/**
 * Single source of truth for where uploaded files live.
 * `UPLOAD_DIR` wins; otherwise the legacy layout is preserved so files stored by
 * earlier versions keep resolving (`<repo>/apps/api/uploads` from the repo root,
 * `<cwd>/uploads` when started from the API package).
 */
export function getUploadDir(env: Env = process.env): string {
  const configured = env.UPLOAD_DIR?.trim();
  if (configured) return path.resolve(configured);
  const cwd = process.cwd();
  return fs.existsSync(path.join(cwd, 'apps', 'api'))
    ? path.join(cwd, 'apps', 'api', 'uploads')
    : path.join(cwd, 'uploads');
}

let ephemeralUploadSecret: string | undefined;

/**
 * HMAC key for signed attachment URLs. `UPLOAD_URL_SECRET` is preferred;
 * `JWT_SECRET` is accepted as a legacy fallback so existing deployments keep
 * working. Development without either gets a random per-process key (signed
 * links then simply stop working after a restart).
 */
export function getUploadUrlSecret(env: Env = process.env): string {
  const configured = env.UPLOAD_URL_SECRET?.trim() || env.JWT_SECRET?.trim();
  if (configured) return configured;
  if (isProduction(env)) {
    throw new Error('UPLOAD_URL_SECRET is required in production');
  }
  ephemeralUploadSecret ??= randomBytes(32).toString('hex');
  return ephemeralUploadSecret;
}

// ─── Startup validation ──────────────────────────────────────────────────────

export interface EnvReport {
  errors: string[];
  warnings: string[];
}

export function checkEnvironment(env: Env = process.env): EnvReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const production = isProduction(env);

  for (const name of REQUIRED_ENV) {
    if (!env[name]?.trim()) errors.push(`${name} is not set`);
  }

  if (parseList(env.WEB_ORIGIN).includes('*')) {
    errors.push("WEB_ORIGIN must list explicit origins; '*' is not allowed");
  } else if (!env.WEB_ORIGIN?.trim()) {
    if (production) {
      errors.push('WEB_ORIGIN is not set (comma-separated list of allowed web origins)');
    } else {
      warnings.push('WEB_ORIGIN is not set; allowing http://localhost:3000 and http://127.0.0.1:3000 only');
    }
  }

  const uploadSecret = env.UPLOAD_URL_SECRET?.trim() || env.JWT_SECRET?.trim();
  if (production) {
    if (!uploadSecret) {
      errors.push('UPLOAD_URL_SECRET is not set');
    } else if (uploadSecret.length < MIN_SECRET_LENGTH) {
      errors.push(`UPLOAD_URL_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
    } else if (!env.UPLOAD_URL_SECRET?.trim()) {
      warnings.push('UPLOAD_URL_SECRET is not set; falling back to JWT_SECRET. Set a dedicated value.');
    }
  }

  if (!env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()) {
    warnings.push('NEXT_PUBLIC_SUPABASE_ANON_KEY is not set; logins will use the service-role key');
  }

  return { errors, warnings };
}

/** Throws one error naming every missing/invalid variable; returns warnings. */
export function validateEnvironment(env: Env = process.env): string[] {
  const { errors, warnings } = checkEnvironment(env);
  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration: ${errors.join('; ')}`);
  }
  return warnings;
}
