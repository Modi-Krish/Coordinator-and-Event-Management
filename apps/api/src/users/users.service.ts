import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { randomInt } from 'node:crypto';
import type { AuthUser } from '../auth/auth-user';
import { AuthorizationService } from '../auth/authorization.service';
import { ROLE_RANK, SUPERVISOR_GRANTABLE_DESIGNATIONS } from '../common/designations';
import { isUniqueViolation } from '../common/prisma-errors';
import { SupabaseAdminService } from '../common/supabase-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import type { CreateUserDto, UpdateRolesDto } from './dto/users.dto';

// Staleness threshold: 5 minutes
const LOCATION_STALE_THRESHOLD_MS = 5 * 60 * 1000;

export type LocationStatus = 'LIVE' | 'STALE' | 'SHARING_DISABLED' | 'UNAVAILABLE';

/** Never return the whole row: `passwordHash` and internal flags stay server-side. */
const PUBLIC_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  roles: true,
  designations: true,
  status: true,
  isActive: true,
  locationSharingEnabled: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** 16 random characters (no look-alikes), guaranteed to mix upper, lower and digits. */
export function generateTemporaryPassword(): string {
  for (;;) {
    let candidate = '';
    for (let i = 0; i < 16; i++) {
      candidate += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
    }
    if (/[A-Z]/.test(candidate) && /[a-z]/.test(candidate) && /\d/.test(candidate)) {
      return candidate;
    }
  }
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationService: AuthorizationService,
    private readonly supabase: SupabaseAdminService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /**
   * A caller may only grant roles strictly below their own level, and only
   * administrators may hand out the FACULTY / CORE / MANAGER designations.
   */
  private assertCanGrant(actor: AuthUser, roles: Role[], designations: string[]) {
    if (actor.roles?.includes(Role.ADMIN)) return;

    const actorRank = Math.max(-1, ...(actor.roles ?? []).map((r) => ROLE_RANK[r]));
    if (roles.some((r) => ROLE_RANK[r] >= actorRank)) {
      throw new ForbiddenException('You cannot grant a role at or above your own level');
    }
    if (
      designations.some(
        (d) => !(SUPERVISOR_GRANTABLE_DESIGNATIONS as readonly string[]).includes(d),
      )
    ) {
      throw new ForbiddenException(
        'Only administrators can assign the FACULTY, CORE or MANAGER designations',
      );
    }
  }

  /**
   * Creates a real, sign-in-capable account: a Supabase identity with a random
   * one-time password (returned once, never stored or logged) plus the profile
   * row with the SAME id. If the profile cannot be written the identity is
   * rolled back, so no half-created accounts are left behind.
   */
  async createUser(actor: AuthUser, dto: CreateUserDto) {
    const roles = dto.roles ?? (dto.role ? [dto.role] : [Role.STAFF]);
    const designations = dto.designations ?? [];
    this.assertCanGrant(actor, roles, designations);

    let managerId = actor.userId;
    if (dto.reportingManagerId && actor.roles?.includes(Role.ADMIN)) {
      const manager = await this.prisma.user.findUnique({
        where: { id: dto.reportingManagerId },
        select: { id: true, isActive: true },
      });
      if (!manager?.isActive) throw new NotFoundException('Reporting manager not found');
      managerId = manager.id;
    }

    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });
    if (existing) throw new ConflictException('Email already registered');

    const temporaryPassword = generateTemporaryPassword();
    const { id } = await this.supabase.createUser({
      email: dto.email,
      password: temporaryPassword,
      emailConfirm: true,
    });

    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            id,
            email: dto.email,
            name: dto.name,
            phone: dto.phone,
            passwordHash: '', // legacy column; Supabase holds the credential
            roles,
            designations,
          },
          select: PUBLIC_USER_SELECT,
        });
        await tx.userRelationship.create({
          data: { managerUserId: managerId, subordinateUserId: id, relationshipType: 'DIRECT_REPORT' },
        });
        await tx.auditLog.create({
          data: {
            action: 'USER_CREATED',
            entityType: 'USER',
            entityId: id,
            actorId: actor.userId,
            newValues: { roles, designations, managerId },
          },
        });
        return created;
      });
      return { user, temporaryPassword };
    } catch (err) {
      await this.supabase.deleteUser(id);
      if (isUniqueViolation(err)) throw new ConflictException('Email already registered');
      throw err;
    }
  }

  async getMyTeam(userId: string, roles: Role[], designations: string[] = []) {
    const isSupervisorOrAdmin = roles.includes(Role.SUPERVISOR) || roles.includes(Role.ADMIN);
    const isManager = designations.map((d) => d.toUpperCase()).includes('MANAGER');

    if (isSupervisorOrAdmin || isManager) {
      return this.prisma.user.findMany({
        select: {
          id: true,
          name: true,
          email: true,
          roles: true,
          designations: true,
          status: true,
          isActive: true,
          locationSharingEnabled: true,
          lastLocationAt: true,
        },
      });
    }

    const relations = await this.prisma.userRelationship.findMany({
      where: { managerUserId: userId },
      include: {
        subordinate: {
          select: {
            id: true,
            name: true,
            email: true,
            roles: true,
            designations: true,
            status: true,
            isActive: true,
            locationSharingEnabled: true,
            lastLocationAt: true,
          },
        },
      },
    });

    return relations.map((r) => r.subordinate);
  }

  /**
   * Two levels: the caller's direct reports and, for each of them, their own
   * direct reports. Users are loaded with explicit selects only: an `include`
   * would return the whole row, legacy `passwordHash` included.
   * (Schema naming: `managerRelations` are the rows in which that user is the
   * manager, so they lead down the tree.)
   */
  async getHierarchy(userId: string) {
    return this.prisma.userRelationship.findMany({
      where: { managerUserId: userId },
      include: {
        subordinate: {
          select: {
            ...PUBLIC_USER_SELECT,
            managerRelations: {
              select: {
                relationshipType: true,
                subordinate: {
                  select: {
                    id: true,
                    name: true,
                    designations: true,
                    roles: true,
                    status: true,
                    locationSharingEnabled: true,
                  },
                },
              },
            },
          },
        },
      },
    });
  }

  /**
   * ADMIN only (enforced by the controller). Validated enums, an audit record,
   * and protection against locking everybody out: the last active
   * administrator cannot lose the ADMIN role.
   */
  async updateRolesAndDesignations(actor: AuthUser, targetId: string, dto: UpdateRolesDto) {
    if (!dto.roles && !dto.designations) {
      throw new BadRequestException('Provide roles and/or designations');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, roles: true, designations: true, isActive: true },
    });
    if (!target) throw new NotFoundException('User not found');

    if (
      dto.roles &&
      target.isActive &&
      target.roles.includes(Role.ADMIN) &&
      !dto.roles.includes(Role.ADMIN)
    ) {
      const otherAdmins = await this.prisma.user.count({
        where: { roles: { has: Role.ADMIN }, isActive: true, id: { not: targetId } },
      });
      if (otherAdmins === 0) {
        throw new ConflictException('Cannot remove the last active administrator');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: targetId },
        data: {
          ...(dto.roles ? { roles: dto.roles } : {}),
          ...(dto.designations ? { designations: dto.designations } : {}),
        },
        select: PUBLIC_USER_SELECT,
      });
      await tx.auditLog.create({
        data: {
          action: 'ROLES_CHANGED',
          entityType: 'USER',
          entityId: targetId,
          actorId: actor.userId,
          oldValues: { roles: target.roles, designations: target.designations },
          newValues: { roles: updated.roles, designations: updated.designations },
        },
      });
      return updated;
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Location Sharing Controls (Phase 5)
  // ─────────────────────────────────────────────────────────────────────────

  /** Toggle location sharing on/off for the current user. */
  async setLocationSharing(userId: string, enabled: boolean) {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { locationSharingEnabled: enabled },
      select: { id: true, name: true, locationSharingEnabled: true, lastLocationAt: true },
    });
    this.realtime.announceSharing(userId, enabled);
    return updated;
  }

  /** Get location status of users visible to the requesting supervisor. */
  async getTeamLocations(viewer: AuthUser) {
    const canViewAll =
      viewer.roles?.includes(Role.SUPERVISOR) ||
      viewer.roles?.includes(Role.ADMIN) ||
      (viewer.designations ?? []).map((d: string) => d.toUpperCase()).includes('MANAGER');

    const select = {
      id: true,
      name: true,
      designations: true,
      status: true,
      locationSharingEnabled: true,
      lastLocationAt: true,
      locationHistory: {
        take: 1,
        orderBy: { recordedAt: 'desc' },
        select: { latitude: true, longitude: true, accuracy: true },
      },
    } satisfies Prisma.UserSelect;

    let targetUsers: Array<Prisma.UserGetPayload<{ select: typeof select }>>;

    if (canViewAll) {
      targetUsers = await this.prisma.user.findMany({ select });
    } else {
      const rels = await this.prisma.userRelationship.findMany({
        where: { managerUserId: viewer.userId },
        include: { subordinate: { select } },
      });
      targetUsers = rels.map((r) => r.subordinate);
    }

    const now = Date.now();

    return targetUsers.map((u) => {
      let locationStatus: LocationStatus = 'UNAVAILABLE';
      // Sent along so that the browser can keep ageing the position without
      // comparing its own clock, which may be wrong, with the server's.
      const locationAgeMs = u.lastLocationAt ? now - new Date(u.lastLocationAt).getTime() : null;

      if (!u.locationSharingEnabled) {
        locationStatus = 'SHARING_DISABLED';
      } else if (locationAgeMs !== null) {
        locationStatus = locationAgeMs <= LOCATION_STALE_THRESHOLD_MS ? 'LIVE' : 'STALE';
      }

      const latest = u.locationSharingEnabled ? u.locationHistory?.[0] : undefined;

      return {
        userId: u.id,
        name: u.name,
        designations: u.designations,
        status: u.status,
        locationSharingEnabled: u.locationSharingEnabled,
        lastLocationAt: u.lastLocationAt,
        locationAgeMs,
        locationStatus,
        lat: latest?.latitude ?? null,
        lng: latest?.longitude ?? null,
        accuracy: latest?.accuracy ?? null,
      };
    });
  }

  /** Last known location of a user, if the viewer is authorised. 404 for unknown users. */
  async getUserLastLocation(viewer: AuthUser, targetUserId: string) {
    const canView = await this.authorizationService.canViewUserLocation(viewer, targetUserId);
    if (!canView) {
      throw new ForbiddenException("Not authorized to view this user's location.");
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { locationSharingEnabled: true, lastLocationAt: true },
    });
    if (!target) throw new NotFoundException('User not found');

    if (!target.locationSharingEnabled) {
      return { locationStatus: 'SHARING_DISABLED', location: null };
    }

    const lastLoc = await this.prisma.locationHistory.findFirst({
      where: { userId: targetUserId },
      orderBy: { recordedAt: 'desc' },
    });

    if (!lastLoc) {
      return { locationStatus: 'UNAVAILABLE', location: null };
    }

    const ageMs = Date.now() - new Date(lastLoc.recordedAt).getTime();
    const locationStatus: LocationStatus = ageMs <= LOCATION_STALE_THRESHOLD_MS ? 'LIVE' : 'STALE';

    return {
      locationStatus,
      lastLocationAt: lastLoc.recordedAt,
      location: {
        latitude: lastLoc.latitude,
        longitude: lastLoc.longitude,
        accuracy: lastLoc.accuracy,
      },
    };
  }
}
