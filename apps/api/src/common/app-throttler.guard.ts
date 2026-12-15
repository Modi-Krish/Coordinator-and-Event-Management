import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { AuthUser } from '../auth/auth-user';

/**
 * Rate limit keyed by user when authenticated (place AFTER JwtAuthGuard in
 * `@UseGuards`), otherwise by client IP. Applied per controller rather than
 * globally so it can never be evaluated for WebSocket contexts.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: Record<string, any>): Promise<string> {
    const user = req.user as AuthUser | undefined;
    return Promise.resolve(user?.userId ?? req.ip ?? 'unknown');
  }
}
