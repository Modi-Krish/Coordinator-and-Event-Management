import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface VerifiedAuthUser {
  id: string;
  email: string | null;
}

export interface PasswordSession {
  userId: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

// Server-side clients must never keep a session: the shared admin client would
// otherwise start acting as the last user who signed in.
const CLIENT_OPTIONS = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
} as const;

interface AuthErrorLike {
  name?: string;
  status?: number;
  code?: string;
  message?: string;
}

/**
 * Network failures, Supabase 5xx and its rate limit (429) — not the caller's
 * fault. All users share this server's address as far as Supabase is concerned,
 * so a 429 says nothing about the token or password it answered: treating it as
 * a refusal would sign people out.
 *
 * The same goes for "Invalid API key" and "Legacy API keys are disabled" (401):
 * Supabase refuses this server, not the user. Passing that on as a 401 looked like
 * a wrong password or an expired session, for everybody at once.
 */
function isTransient(error: AuthErrorLike | null | undefined): boolean {
  if (!error) return false;
  return (
    error.name === 'AuthRetryableFetchError' ||
    (error.status === 401 && /api key/i.test(error.message ?? '')) ||
    (typeof error.status === 'number' && (error.status === 0 || error.status === 429 || error.status >= 500))
  );
}

/**
 * The only place in the API that talks to Supabase Auth. Replaces three
 * separately-constructed service-role clients (auth service, JWT guard,
 * gateway). The client is created lazily so the app can boot (and be tested)
 * without Supabase credentials; the first real call fails with a clear 503.
 */
@Injectable()
export class SupabaseAdminService {
  private readonly logger = new Logger(SupabaseAdminService.name);
  private adminClient?: SupabaseClient;
  private readonly ensuredBuckets = new Set<string>();

  private requireUrl(): string {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!url) {
      this.logger.error('NEXT_PUBLIC_SUPABASE_URL is not set');
      throw new ServiceUnavailableException('Authentication provider is not configured');
    }
    return url;
  }

  private get admin(): SupabaseClient {
    if (!this.adminClient) {
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!key) {
        this.logger.error('SUPABASE_SERVICE_ROLE_KEY is not set');
        throw new ServiceUnavailableException('Authentication provider is not configured');
      }
      this.adminClient = createClient(this.requireUrl(), key, CLIENT_OPTIONS);
    }
    return this.adminClient;
  }

  /** Validates an access token with Supabase and returns the identity behind it. */
  async verifyAccessToken(token: string): Promise<VerifiedAuthUser> {
    let result;
    try {
      result = await this.admin.auth.getUser(token);
    } catch (err) {
      this.logger.warn(`Token verification failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Authentication service unavailable');
    }
    const { data, error } = result;
    if (error || !data.user) {
      if (isTransient(error)) {
        this.logger.warn(`Token verification unavailable: ${error?.message}`);
        throw new ServiceUnavailableException('Authentication service unavailable');
      }
      throw new UnauthorizedException('Invalid or expired token');
    }
    return { id: data.user.id, email: data.user.email ?? null };
  }

  /**
   * Password sign-in on a throwaway client (so no session leaks into shared
   * state). Uses the anon key when configured, as Supabase intends.
   */
  async signInWithPassword(email: string, password: string): Promise<PasswordSession> {
    const key =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) {
      this.logger.error('Neither NEXT_PUBLIC_SUPABASE_ANON_KEY nor SUPABASE_SERVICE_ROLE_KEY is set');
      throw new ServiceUnavailableException('Authentication provider is not configured');
    }
    const client = createClient(this.requireUrl(), key, CLIENT_OPTIONS);

    let result;
    try {
      result = await client.auth.signInWithPassword({ email, password });
    } catch (err) {
      this.logger.warn(`Sign-in failed unexpectedly: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Authentication service unavailable');
    }
    const { data, error } = result;
    if (error || !data.session || !data.user) {
      if (isTransient(error)) {
        this.logger.warn(`Sign-in unavailable: ${error?.message}`);
        throw new ServiceUnavailableException('Authentication service unavailable');
      }
      // Same message for unknown email / wrong password: no account enumeration.
      throw new UnauthorizedException('Invalid email or password');
    }
    return {
      userId: data.user.id,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresIn: data.session.expires_in,
    };
  }

  /**
   * Exchanges a Supabase refresh token for a fresh access/refresh token pair
   * on a throwaway client so no session state leaks across users.
   */
  async refreshSession(refreshToken: string): Promise<PasswordSession> {
    const key =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) {
      this.logger.error('Neither NEXT_PUBLIC_SUPABASE_ANON_KEY nor SUPABASE_SERVICE_ROLE_KEY is set');
      throw new ServiceUnavailableException('Authentication provider is not configured');
    }
    const client = createClient(this.requireUrl(), key, CLIENT_OPTIONS);

    let result;
    try {
      result = await client.auth.refreshSession({ refresh_token: refreshToken });
    } catch (err) {
      this.logger.warn(`Session refresh failed unexpectedly: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Authentication service unavailable');
    }
    const { data, error } = result;
    if (error || !data.session || !data.user) {
      if (isTransient(error)) {
        this.logger.warn(`Session refresh unavailable: ${error?.message}`);
        throw new ServiceUnavailableException('Authentication service unavailable');
      }
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    return {
      userId: data.user.id,
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresIn: data.session.expires_in,
    };
  }

  /** Creates an identity in Supabase Auth and returns its id. */
  async createUser(params: {
    email: string;
    password: string;
    emailConfirm?: boolean;
  }): Promise<{ id: string }> {
    let result;
    try {
      result = await this.admin.auth.admin.createUser({
        email: params.email,
        password: params.password,
        email_confirm: params.emailConfirm ?? true,
      });
    } catch (err) {
      this.logger.warn(`createUser failed unexpectedly: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Authentication service unavailable');
    }
    const { data, error } = result;
    if (error || !data.user) {
      if (isTransient(error)) {
        this.logger.warn(`createUser unavailable: ${error?.message}`);
        throw new ServiceUnavailableException('Authentication service unavailable');
      }
      const code = error?.code ?? '';
      if (
        code === 'email_exists' ||
        code === 'user_already_exists' ||
        /already (been )?registered/i.test(error?.message ?? '')
      ) {
        throw new ConflictException('Email already registered');
      }
      if (code === 'weak_password' || error?.name === 'AuthWeakPasswordError') {
        throw new BadRequestException('Password does not meet the strength requirements');
      }
      this.logger.warn(`createUser rejected by Supabase (code: ${code || 'unknown'})`);
      throw new BadRequestException('Unable to create the account');
    }
    return { id: data.user.id };
  }

  /** Best-effort rollback used when the profile row could not be written. */
  async deleteUser(id: string): Promise<void> {
    try {
      const { error } = await this.admin.auth.admin.deleteUser(id);
      if (error) {
        this.logger.error(`Could not roll back auth user ${id}: ${error.message}`);
      }
    } catch (err) {
      this.logger.error(`Could not roll back auth user ${id}: ${(err as Error).message}`);
    }
  }

  /** Creates the bucket when it is missing and refuses to use a public one. */
  async ensurePrivateBucket(bucket: string): Promise<void> {
    if (this.ensuredBuckets.has(bucket)) return;
    try {
      const { data, error } = await this.admin.storage.getBucket(bucket);
      if (data) {
        if (data.public) {
          this.logger.error(
            `Storage bucket "${bucket}" is public, so anyone could open the attachments. Make it private in Supabase (Storage → Edit bucket).`,
          );
          throw new ServiceUnavailableException('Attachment storage unavailable');
        }
        this.ensuredBuckets.add(bucket);
        return;
      }
      if (error) {
        const { error: createErr } = await this.admin.storage.createBucket(bucket, {
          public: false,
        });
        if (createErr && !/already exists/i.test(createErr.message)) {
          this.logger.error(`Could not create storage bucket "${bucket}": ${createErr.message}`);
          throw new ServiceUnavailableException('Attachment storage unavailable');
        }
        this.ensuredBuckets.add(bucket);
      }
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      this.logger.error(`Storage bucket check failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Attachment storage unavailable');
    }
  }

  async uploadToStorage(
    bucket: string,
    objectPath: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.ensurePrivateBucket(bucket);
    try {
      const { error } = await this.admin.storage
        .from(bucket)
        .upload(objectPath, buffer, { contentType, upsert: false });
      if (error) {
        this.logger.error(`Storage upload failed for ${objectPath}: ${error.message}`);
        throw new ServiceUnavailableException('Attachment storage unavailable');
      }
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      this.logger.error(`Storage upload threw for ${objectPath}: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Attachment storage unavailable');
    }
  }

  async deleteFromStorage(bucket: string, objectPath: string): Promise<void> {
    try {
      const { error } = await this.admin.storage.from(bucket).remove([objectPath]);
      if (error) {
        this.logger.warn(`Storage delete failed for ${objectPath}: ${error.message}`);
      }
    } catch (err) {
      this.logger.warn(`Storage delete threw for ${objectPath}: ${(err as Error).message}`);
    }
  }

  async createSignedStorageUrl(
    bucket: string,
    objectPath: string,
    expiresInSeconds: number,
    download = false,
  ): Promise<string | null> {
    try {
      const { data, error } = await this.admin.storage
        .from(bucket)
        .createSignedUrl(objectPath, expiresInSeconds, download ? { download: true } : undefined);
      if (error || !data?.signedUrl) {
        return null;
      }
      return data.signedUrl;
    } catch (err) {
      this.logger.warn(`Signed storage URL failed for ${objectPath}: ${(err as Error).message}`);
      return null;
    }
  }
}
