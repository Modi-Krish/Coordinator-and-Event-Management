import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import {
  checkEnvironment,
  getStorageDriver,
  getSupabaseStorageBucket,
  getTrustProxyHops,
  getUploadDir,
  getUploadMaxBytes,
  getUploadUrlTtlSeconds,
  getWebOrigins,
  isAllowedOrigin,
  isProduction,
  validateEnvironment,
} from './env';

const BASE = {
  DATABASE_URL: 'postgresql://placeholder',
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'placeholder-service-key',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'placeholder-anon-key',
} as NodeJS.ProcessEnv;

const PROD = {
  ...BASE,
  NODE_ENV: 'production',
  WEB_ORIGIN: 'https://app.example.com',
  UPLOAD_URL_SECRET: 'x'.repeat(40),
} as NodeJS.ProcessEnv;

describe('isProduction', () => {
  it('is true for NODE_ENV=production', () => {
    expect(isProduction({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(true);
  });

  it('is true on Render even when NODE_ENV was never set (hardening cannot silently switch off)', () => {
    expect(isProduction({ RENDER: 'true' } as NodeJS.ProcessEnv)).toBe(true);
    expect(getTrustProxyHops({ RENDER: 'true' } as NodeJS.ProcessEnv)).toBe(1);
    expect(getWebOrigins({ RENDER: 'true' } as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('is false for development, test and an unset environment', () => {
    for (const env of [{}, { NODE_ENV: 'development' }, { NODE_ENV: 'test' }, { RENDER: 'false' }]) {
      expect(isProduction(env as NodeJS.ProcessEnv)).toBe(false);
    }
  });
});

describe('checkEnvironment', () => {
  it('passes a complete production configuration with no warnings', () => {
    expect(checkEnvironment(PROD)).toEqual({ errors: [], warnings: [] });
  });

  it('names every missing required variable — and never prints a value', () => {
    const { errors } = checkEnvironment({ NODE_ENV: 'development' } as NodeJS.ProcessEnv);
    expect(errors).toEqual([
      'DATABASE_URL is not set',
      'NEXT_PUBLIC_SUPABASE_URL is not set',
      'SUPABASE_SERVICE_ROLE_KEY is not set',
    ]);
  });

  it('treats a blank value as missing', () => {
    const { errors } = checkEnvironment({ ...BASE, DATABASE_URL: '   ' });
    expect(errors).toContain('DATABASE_URL is not set');
  });

  it('requires WEB_ORIGIN in production but only warns in development', () => {
    const { WEB_ORIGIN: _omit, ...withoutOrigin } = PROD;
    expect(checkEnvironment(withoutOrigin).errors.join(' ')).toContain('WEB_ORIGIN is not set');

    const dev = checkEnvironment({ ...BASE, NODE_ENV: 'development' });
    expect(dev.errors).toEqual([]);
    expect(dev.warnings.join(' ')).toContain('WEB_ORIGIN');
  });

  it("refuses a wildcard WEB_ORIGIN everywhere", () => {
    expect(checkEnvironment({ ...BASE, WEB_ORIGIN: '*' }).errors.join(' ')).toContain("'*' is not allowed");
    expect(checkEnvironment({ ...PROD, WEB_ORIGIN: 'https://a.example.com, *' }).errors.join(' ')).toContain("'*'");
  });

  it('requires a long upload-URL secret in production', () => {
    const { UPLOAD_URL_SECRET: _omit, ...without } = PROD;
    expect(checkEnvironment(without).errors).toContain('UPLOAD_URL_SECRET is not set');
    expect(checkEnvironment({ ...PROD, UPLOAD_URL_SECRET: 'short' }).errors.join(' ')).toContain('at least 32');
  });

  it('accepts the legacy JWT_SECRET as a fallback but nags about it', () => {
    const { UPLOAD_URL_SECRET: _omit, ...without } = PROD;
    const report = checkEnvironment({ ...without, JWT_SECRET: 'j'.repeat(40) });
    expect(report.errors).toEqual([]);
    expect(report.warnings.join(' ')).toContain('falling back to JWT_SECRET');
  });

  it('does not require an upload secret outside production', () => {
    expect(checkEnvironment({ ...BASE, NODE_ENV: 'development', WEB_ORIGIN: 'http://localhost:3000' }).errors).toEqual([]);
  });

  it('warns (does not fail) when the anon key is missing', () => {
    const { NEXT_PUBLIC_SUPABASE_ANON_KEY: _omit, ...without } = PROD;
    const report = checkEnvironment(without);
    expect(report.errors).toEqual([]);
    expect(report.warnings.join(' ')).toContain('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  });
});

describe('validateEnvironment', () => {
  it('returns the warnings when valid', () => {
    expect(validateEnvironment({ ...BASE, NODE_ENV: 'development' })).toEqual(
      expect.arrayContaining([expect.stringContaining('WEB_ORIGIN')]),
    );
  });

  it('throws ONE error that lists everything wrong, and contains no values', () => {
    const secretish = 'sk_live_do_not_print_me';
    try {
      validateEnvironment({ NODE_ENV: 'production', SUPABASE_SERVICE_ROLE_KEY: secretish } as NodeJS.ProcessEnv);
      throw new Error('should have thrown');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('DATABASE_URL is not set');
      expect(message).toContain('WEB_ORIGIN is not set');
      expect(message).toContain('UPLOAD_URL_SECRET is not set');
      expect(message).not.toContain(secretish);
    }
  });
});

describe('web origins / CORS', () => {
  it('defaults to localhost in development', () => {
    expect(getWebOrigins({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
  });

  it('has no default in production', () => {
    expect(getWebOrigins({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toEqual([]);
  });

  it('parses a comma list, trimming spaces and trailing slashes, and ignores *', () => {
    expect(
      getWebOrigins({ WEB_ORIGIN: ' https://a.example.com/ ,https://b.example.com, * ' } as NodeJS.ProcessEnv),
    ).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('allows only listed origins, plus requests that carry no Origin header', () => {
    const env = { NODE_ENV: 'production', WEB_ORIGIN: 'https://app.example.com' } as NodeJS.ProcessEnv;
    expect(isAllowedOrigin('https://app.example.com', env)).toBe(true);
    expect(isAllowedOrigin('https://app.example.com/', env)).toBe(true);
    expect(isAllowedOrigin('https://evil.example.com', env)).toBe(false);
    expect(isAllowedOrigin('https://app.example.com.evil.com', env)).toBe(false);
    expect(isAllowedOrigin('null', env)).toBe(false);
    expect(isAllowedOrigin(undefined, env)).toBe(true);
  });

  it('denies every browser origin in production when nothing is configured', () => {
    expect(isAllowedOrigin('https://anything.example.com', { NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(false);
  });
});

describe('trust proxy', () => {
  it('defaults to 1 hop in production (Render) and 0 elsewhere', () => {
    expect(getTrustProxyHops({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(1);
    expect(getTrustProxyHops({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toBe(0);
  });

  it('honours TRUST_PROXY but ignores nonsense', () => {
    expect(getTrustProxyHops({ TRUST_PROXY: '2' } as NodeJS.ProcessEnv)).toBe(2);
    expect(getTrustProxyHops({ TRUST_PROXY: '0', NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(0);
    expect(getTrustProxyHops({ TRUST_PROXY: 'true', NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(1);
    expect(getTrustProxyHops({ TRUST_PROXY: '999' } as NodeJS.ProcessEnv)).toBe(0);
  });
});

describe('upload settings', () => {
  it('has sane defaults', () => {
    expect(getUploadMaxBytes({} as NodeJS.ProcessEnv)).toBe(15 * 1024 * 1024);
    expect(getUploadUrlTtlSeconds({} as NodeJS.ProcessEnv)).toBe(3600);
  });

  it('accepts overrides and rejects garbage', () => {
    expect(getUploadMaxBytes({ UPLOAD_MAX_BYTES: '1048576' } as NodeJS.ProcessEnv)).toBe(1_048_576);
    expect(getUploadMaxBytes({ UPLOAD_MAX_BYTES: '-5' } as NodeJS.ProcessEnv)).toBe(15 * 1024 * 1024);
    expect(getUploadMaxBytes({ UPLOAD_MAX_BYTES: 'lots' } as NodeJS.ProcessEnv)).toBe(15 * 1024 * 1024);
    expect(getUploadUrlTtlSeconds({ UPLOAD_URL_TTL_SECONDS: '0' } as NodeJS.ProcessEnv)).toBe(3600);
  });

  it('UPLOAD_DIR wins and is resolved to an absolute path', () => {
    const dir = getUploadDir({ UPLOAD_DIR: 'some/where' } as NodeJS.ProcessEnv);
    expect(path.isAbsolute(dir)).toBe(true);
    expect(dir.endsWith(path.join('some', 'where'))).toBe(true);
  });

  it('falls back to an uploads folder when UPLOAD_DIR is unset', () => {
    expect(getUploadDir({} as NodeJS.ProcessEnv).endsWith('uploads')).toBe(true);
  });

  it('selects supabase storage on Render unless UPLOAD_DIR or STORAGE_DRIVER=local is set', () => {
    expect(getStorageDriver({} as NodeJS.ProcessEnv)).toBe('local');
    expect(getStorageDriver({ RENDER: 'true' } as NodeJS.ProcessEnv)).toBe('supabase');
    expect(getStorageDriver({ RENDER: 'true', UPLOAD_DIR: '/var/data/uploads' } as NodeJS.ProcessEnv)).toBe('local');
    expect(getStorageDriver({ RENDER: 'true', STORAGE_DRIVER: 'local' } as NodeJS.ProcessEnv)).toBe('local');
    expect(getStorageDriver({ SUPABASE_STORAGE_BUCKET: 'custom-bucket' } as NodeJS.ProcessEnv)).toBe('supabase');
    expect(getSupabaseStorageBucket({} as NodeJS.ProcessEnv)).toBe('issue-attachments');
    expect(getSupabaseStorageBucket({ SUPABASE_STORAGE_BUCKET: 'my-bucket' } as NodeJS.ProcessEnv)).toBe('my-bucket');
  });
});
