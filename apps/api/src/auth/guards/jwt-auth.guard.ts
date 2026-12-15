import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { extractBearerToken } from '../../common/bearer';
import { SupabaseAdminService } from '../../common/supabase-admin.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthUser } from '../auth-user';

/**
 * Validates the Supabase access token, loads the app profile (roles,
 * designations) and enforces `isActive`. Deliberately logs nothing: tokens and
 * e-mail addresses must never reach the logs.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseAdminService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, unknown>; user?: AuthUser }>();

    const token = extractBearerToken(request.headers.authorization);
    if (!token) throw new UnauthorizedException('Missing token');

    const identity = await this.supabase.verifyAccessToken(token);

    const dbUser = await this.prisma.user.findUnique({
      where: { id: identity.id },
      select: {
        id: true,
        email: true,
        name: true,
        roles: true,
        designations: true,
        isActive: true,
      },
    });
    if (!dbUser) throw new UnauthorizedException('User profile not found');
    if (!dbUser.isActive) throw new UnauthorizedException('Account is deactivated');

    request.user = {
      userId: dbUser.id,
      email: dbUser.email,
      name: dbUser.name,
      roles: dbUser.roles,
      designations: dbUser.designations,
      isActive: dbUser.isActive,
    };
    return true;
  }
}
