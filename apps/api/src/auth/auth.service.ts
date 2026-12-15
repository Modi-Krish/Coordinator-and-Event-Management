import { ConflictException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { isUniqueViolation } from '../common/prisma-errors';
import { SupabaseAdminService, type PasswordSession } from '../common/supabase-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseAdminService,
  ) {}

  /**
   * Self-registration. The new user is always a CITIZEN/STUDENT — roles are
   * never taken from the request (BR-AUTH-01). The Supabase identity and the
   * profile row are created as a unit: if the profile cannot be written the
   * identity is removed again, so no orphan can sign in without a profile.
   */
  async register(dto: RegisterDto) {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });
    if (existing) throw new ConflictException('Email already registered');

    const { id } = await this.supabase.createUser({
      email: dto.email,
      password: dto.password,
      emailConfirm: true,
    });

    try {
      await this.prisma.user.create({
        data: {
          id,
          email: dto.email,
          name: dto.name,
          passwordHash: '', // legacy column; Supabase is the only credential store
          roles: [Role.CITIZEN],
          designations: ['STUDENT'],
        },
      });
    } catch (err) {
      await this.supabase.deleteUser(id);
      if (isUniqueViolation(err)) throw new ConflictException('Email already registered');
      throw err;
    }

    return this.login({ email: dto.email, password: dto.password });
  }

  async login(dto: LoginDto) {
    const session = await this.supabase.signInWithPassword(dto.email, dto.password);
    return this.buildSessionResponse(session, true);
  }

  async refresh(refreshToken: string) {
    const session = await this.supabase.refreshSession(refreshToken);
    return this.buildSessionResponse(session, false);
  }

  private async buildSessionResponse(session: PasswordSession, recordLogin: boolean) {
    const user = await this.prisma.user.findUnique({ where: { id: session.userId } });
    if (!user) throw new UnauthorizedException('User profile not found');
    if (!user.isActive) throw new UnauthorizedException('Account is deactivated');

    if (recordLogin) {
      // Best effort: a failed bookkeeping write must not block a valid sign-in.
      await this.prisma.user
        .update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
        .catch((err: Error) => this.logger.warn(`Could not record last login: ${err.message}`));
    }

    return {
      access_token: session.accessToken,
      refresh_token: session.refreshToken,
      expires_in: session.expiresIn,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        roles: user.roles,
        designations: user.designations,
        locationSharingEnabled: user.locationSharingEnabled,
      },
    };
  }
}
