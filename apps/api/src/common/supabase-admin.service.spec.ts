import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

const createClient = vi.fn();
vi.mock('@supabase/supabase-js', () => ({ createClient: (...args: unknown[]) => createClient(...args) }));

import { SupabaseAdminService } from './supabase-admin.service';

function fakeClient() {
  return {
    auth: {
      getUser: vi.fn(),
      signInWithPassword: vi.fn(),
      refreshSession: vi.fn(),
      admin: { createUser: vi.fn(), deleteUser: vi.fn() },
    },
    storage: { getBucket: vi.fn(), createBucket: vi.fn(), from: vi.fn() },
  };
}

describe('SupabaseAdminService', () => {
  const saved = { ...process.env };
  let client: ReturnType<typeof fakeClient>;
  let service: SupabaseAdminService;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-placeholder';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-placeholder';
    client = fakeClient();
    createClient.mockReset().mockReturnValue(client);
    service = new SupabaseAdminService();
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  describe('configuration', () => {
    it('can be constructed without any credentials (the app boots and tests run)', () => {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      expect(() => new SupabaseAdminService()).not.toThrow();
      expect(createClient).not.toHaveBeenCalled();
    });

    it('answers 503 with a generic message (not a stack trace) when credentials are missing', async () => {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      await expect(service.verifyAccessToken('t')).rejects.toThrow(ServiceUnavailableException);
    });

    it('never persists a session on a server-side client', async () => {
      client.auth.getUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'a@b.co' } }, error: null });
      await service.verifyAccessToken('t');
      expect(createClient).toHaveBeenCalledWith(
        'https://example.supabase.co',
        'service-role-placeholder',
        expect.objectContaining({
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        }),
      );
    });

    it('reuses ONE admin client for every verification (it used to be three)', async () => {
      client.auth.getUser.mockResolvedValue({ data: { user: { id: 'u1', email: null } }, error: null });
      await service.verifyAccessToken('a');
      await service.verifyAccessToken('b');
      expect(createClient).toHaveBeenCalledTimes(1);
    });
  });

  describe('verifyAccessToken', () => {
    it('returns the identity behind a good token', async () => {
      client.auth.getUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'a@b.co' } }, error: null });
      await expect(service.verifyAccessToken('good')).resolves.toEqual({ id: 'u1', email: 'a@b.co' });
      expect(client.auth.getUser).toHaveBeenCalledWith('good');
    });

    it('401 for an invalid or expired token', async () => {
      client.auth.getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthApiError', status: 401, message: 'bad jwt' } });
      await expect(service.verifyAccessToken('bad')).rejects.toThrow(UnauthorizedException);
    });

    it('503 (not 401) when Supabase is unreachable, so a provider blip does not log everyone out', async () => {
      client.auth.getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' } });
      await expect(service.verifyAccessToken('t')).rejects.toThrow(ServiceUnavailableException);

      client.auth.getUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthApiError', status: 502, message: 'bad gateway' } });
      await expect(service.verifyAccessToken('t')).rejects.toThrow(ServiceUnavailableException);

      client.auth.getUser.mockRejectedValue(new Error('ECONNRESET'));
      await expect(service.verifyAccessToken('t')).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe("Supabase's own rate limit (429)", () => {
    // Every user reaches Supabase from this server's one address, so the limit is
    // shared. Answering 401 would sign everybody out for it.
    const limited = { name: 'AuthApiError', status: 429, code: 'over_request_rate_limit', message: 'Request rate limit reached' };

    it('is "try again later" when checking a token, renewing a session and signing in', async () => {
      client.auth.getUser.mockResolvedValue({ data: { user: null }, error: limited });
      client.auth.refreshSession.mockResolvedValue({ data: { user: null, session: null }, error: limited });
      client.auth.signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: limited });

      await expect(service.verifyAccessToken('t')).rejects.toThrow(ServiceUnavailableException);
      await expect(service.refreshSession('r')).rejects.toThrow(ServiceUnavailableException);
      await expect(service.signInWithPassword('a@b.co', 'pw')).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('a key of this server that Supabase refuses', () => {
    // Supabase answers 401 for it, like for a bad token. Passing that on signed
    // everybody out and looked like a wrong password.
    it.each(['Invalid API key', 'Legacy API keys are disabled'])('"%s" is 503, never 401, and is logged', async (message) => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const refused = { name: 'AuthApiError', status: 401, message };
      client.auth.getUser.mockResolvedValue({ data: { user: null }, error: refused });
      client.auth.refreshSession.mockResolvedValue({ data: { user: null, session: null }, error: refused });
      client.auth.signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: refused });
      client.auth.admin.createUser.mockResolvedValue({ data: { user: null }, error: refused });

      await expect(service.verifyAccessToken('t')).rejects.toThrow(ServiceUnavailableException);
      await expect(service.refreshSession('r')).rejects.toThrow(ServiceUnavailableException);
      await expect(service.signInWithPassword('a@b.co', 'pw')).rejects.toThrow(ServiceUnavailableException);
      await expect(service.createUser({ email: 'a@b.co', password: 'pw' })).rejects.toThrow(ServiceUnavailableException);

      expect(warn).toHaveBeenCalledTimes(4);
      for (const [line] of warn.mock.calls) expect(line).toContain(message);
      warn.mockRestore();
    });
  });

  describe('ensurePrivateBucket', () => {
    const missing = { data: null, error: { name: 'StorageApiError', message: 'Bucket not found' } };

    it('creates a missing bucket as private, and checks only once', async () => {
      client.storage.getBucket.mockResolvedValue(missing);
      client.storage.createBucket.mockResolvedValue({ data: { name: 'b' }, error: null });

      await service.ensurePrivateBucket('b');
      await service.ensurePrivateBucket('b');
      expect(client.storage.createBucket).toHaveBeenCalledExactlyOnceWith('b', { public: false });
      expect(client.storage.getBucket).toHaveBeenCalledTimes(1);
    });

    it('accepts an existing private bucket without touching it', async () => {
      client.storage.getBucket.mockResolvedValue({ data: { id: 'b', public: false }, error: null });
      await service.ensurePrivateBucket('b');
      expect(client.storage.createBucket).not.toHaveBeenCalled();
    });

    it('refuses a public bucket: anyone could open the attachments', async () => {
      client.storage.getBucket.mockResolvedValue({ data: { id: 'b', public: true }, error: null });
      await expect(service.ensurePrivateBucket('b')).rejects.toThrow(ServiceUnavailableException);
    });

    it('is fine when somebody else created it at the same moment', async () => {
      client.storage.getBucket.mockResolvedValue(missing);
      client.storage.createBucket.mockResolvedValue({ data: null, error: { message: 'The resource already exists' } });
      await expect(service.ensurePrivateBucket('b')).resolves.toBeUndefined();
    });

    it('answers 503, and tries again next time, when Supabase cannot be reached', async () => {
      client.storage.getBucket.mockResolvedValue({ data: null, error: { message: 'fetch failed' } });
      client.storage.createBucket.mockResolvedValue({ data: null, error: { message: 'fetch failed' } });
      await expect(service.ensurePrivateBucket('b')).rejects.toThrow(ServiceUnavailableException);

      client.storage.getBucket.mockResolvedValue({ data: { id: 'b', public: false }, error: null });
      await expect(service.ensurePrivateBucket('b')).resolves.toBeUndefined();
    });
  });

  describe('signInWithPassword', () => {
    it('prefers the anon key, on a throwaway client', async () => {
      client.auth.signInWithPassword.mockResolvedValue({
        data: { user: { id: 'u1' }, session: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } },
        error: null,
      });
      const session = await service.signInWithPassword('a@b.co', 'pw');

      expect(session).toEqual({ userId: 'u1', accessToken: 'at', refreshToken: 'rt', expiresIn: 3600 });
      expect(createClient.mock.calls[0][1]).toBe('anon-placeholder');
    });

    it('gives the same generic 401 for any credential failure (no account enumeration)', async () => {
      for (const message of ['Invalid login credentials', 'Email not confirmed', 'User not found']) {
        client.auth.signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: { name: 'AuthApiError', status: 400, message } });
        const err = await service.signInWithPassword('a@b.co', 'pw').catch((e) => e);
        expect(err).toBeInstanceOf(UnauthorizedException);
        expect(err.message).toBe('Invalid email or password');
      }
    });

    it('503 when the provider is down', async () => {
      client.auth.signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: { name: 'AuthRetryableFetchError', status: 0, message: 'x' } });
      await expect(service.signInWithPassword('a@b.co', 'pw')).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('refreshSession', () => {
    it('exchanges a refresh token on a throwaway client', async () => {
      client.auth.refreshSession.mockResolvedValue({
        data: { user: { id: 'u1' }, session: { access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 } },
        error: null,
      });
      const session = await service.refreshSession('rt1');
      expect(session).toEqual({ userId: 'u1', accessToken: 'at2', refreshToken: 'rt2', expiresIn: 3600 });
      expect(client.auth.refreshSession).toHaveBeenCalledWith({ refresh_token: 'rt1' });
    });

    it('401 when the refresh token is invalid or expired', async () => {
      client.auth.refreshSession.mockResolvedValue({
        data: { user: null, session: null },
        error: { name: 'AuthApiError', status: 400, message: 'Invalid Refresh Token' },
      });
      await expect(service.refreshSession('bad-rt')).rejects.toThrow(UnauthorizedException);
    });

    it('503 when the provider is down', async () => {
      client.auth.refreshSession.mockResolvedValue({
        data: { user: null, session: null },
        error: { name: 'AuthRetryableFetchError', status: 0, message: 'network' },
      });
      await expect(service.refreshSession('rt1')).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('createUser', () => {
    it('returns the new id', async () => {
      client.auth.admin.createUser.mockResolvedValue({ data: { user: { id: 'new-id' } }, error: null });
      await expect(service.createUser({ email: 'a@b.co', password: 'pw' })).resolves.toEqual({ id: 'new-id' });
      expect(client.auth.admin.createUser).toHaveBeenCalledWith({ email: 'a@b.co', password: 'pw', email_confirm: true });
    });

    it.each(['email_exists', 'user_already_exists'])('409 on duplicate email (%s)', async (code) => {
      client.auth.admin.createUser.mockResolvedValue({ data: { user: null }, error: { code, status: 422, message: 'x' } });
      await expect(service.createUser({ email: 'a@b.co', password: 'pw' })).rejects.toThrow(ConflictException);
    });

    it('409 on the legacy "already registered" message', async () => {
      client.auth.admin.createUser.mockResolvedValue({ data: { user: null }, error: { status: 422, message: 'A user with this email address has already been registered' } });
      await expect(service.createUser({ email: 'a@b.co', password: 'pw' })).rejects.toThrow(ConflictException);
    });

    it('400 on a weak password', async () => {
      client.auth.admin.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'weak_password', status: 422, message: 'x' } });
      await expect(service.createUser({ email: 'a@b.co', password: 'pw' })).rejects.toThrow(BadRequestException);
    });

    it('503 when Supabase is down, generic 400 otherwise (provider internals are not leaked)', async () => {
      client.auth.admin.createUser.mockResolvedValue({ data: { user: null }, error: { name: 'AuthRetryableFetchError', status: 0, message: 'x' } });
      await expect(service.createUser({ email: 'a@b.co', password: 'pw' })).rejects.toThrow(ServiceUnavailableException);

      client.auth.admin.createUser.mockResolvedValue({ data: { user: null }, error: { code: 'weird', status: 400, message: 'secret internal detail' } });
      const err = await service.createUser({ email: 'a@b.co', password: 'pw' }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toBe('Unable to create the account');
    });
  });

  describe('deleteUser (rollback)', () => {
    it('deletes the identity', async () => {
      client.auth.admin.deleteUser.mockResolvedValue({ error: null });
      await service.deleteUser('u1');
      expect(client.auth.admin.deleteUser).toHaveBeenCalledWith('u1');
    });

    it('never throws — a failed rollback must not mask the original error', async () => {
      client.auth.admin.deleteUser.mockResolvedValue({ error: { message: 'nope' } });
      await expect(service.deleteUser('u1')).resolves.toBeUndefined();
      client.auth.admin.deleteUser.mockRejectedValue(new Error('network'));
      await expect(service.deleteUser('u1')).resolves.toBeUndefined();
    });
  });
});
