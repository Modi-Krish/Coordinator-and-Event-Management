import { describe, it, expect, beforeEach, vi } from 'vitest';
import { generateTemporaryPassword, UsersService } from './users.service.js';
import { Prisma, Role } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

const admin = { userId: 'admin-1', roles: [Role.ADMIN], designations: [] as string[] };
const supervisor = { userId: 'sup-1', roles: [Role.SUPERVISOR], designations: [] as string[] };
const staff = { userId: 'staff-1', roles: [Role.STAFF], designations: [] as string[] };

describe('UsersService - Location Sharing & Team Visibility', () => {
  let service: UsersService;
  let mockPrisma: any;
  let mockAuthService: any;
  let mockSupabase: any;
  let mockRealtime: any;

  beforeEach(() => {
    mockPrisma = {
      user: {
        update: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      userRelationship: {
        findMany: vi.fn(),
      },
    };

    mockAuthService = {
      canViewUserLocation: vi.fn(),
    };

    mockSupabase = { createUser: vi.fn(), deleteUser: vi.fn() };
    mockRealtime = { announceSharing: vi.fn() };

    service = new UsersService(mockPrisma, mockAuthService, mockSupabase, mockRealtime);
  });

  describe('setLocationSharing', () => {
    it('should update locationSharingEnabled flag in DB', async () => {
      mockPrisma.user.update.mockResolvedValue({
        id: 'coord-1',
        name: 'Alice',
        locationSharingEnabled: true,
        lastLocationAt: null,
      });

      const res = await service.setLocationSharing('coord-1', true);
      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'coord-1' },
        data: { locationSharingEnabled: true },
        select: expect.any(Object),
      });
      expect(res.locationSharingEnabled).toBe(true);
    });

    it('tells the live channel, after the change was stored and never when it was not', async () => {
      mockPrisma.user.update.mockResolvedValue({ id: 'coord-1', locationSharingEnabled: false });
      await service.setLocationSharing('coord-1', false);
      expect(mockRealtime.announceSharing).toHaveBeenCalledExactlyOnceWith('coord-1', false);

      mockRealtime.announceSharing.mockClear();
      mockPrisma.user.update.mockRejectedValue(new Error('db down'));
      await expect(service.setLocationSharing('coord-1', true)).rejects.toThrow('db down');
      expect(mockRealtime.announceSharing).not.toHaveBeenCalled();
    });
  });

  describe('getTeamLocations', () => {
    it('should classify locationStatus as SHARING_DISABLED when user has sharing turned off', async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        {
          id: 'u-1',
          name: 'Disabled Coord',
          locationSharingEnabled: false,
          lastLocationAt: new Date(),
        },
      ]);

      const list = await service.getTeamLocations(supervisor);
      expect(list[0].locationStatus).toBe('SHARING_DISABLED');
    });

    it('should classify locationStatus as LIVE when updated recently', async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        {
          id: 'u-2',
          name: 'Active Coord',
          locationSharingEnabled: true,
          lastLocationAt: new Date(Date.now() - 30 * 1000), // 30 sec ago (threshold is 5 mins)
        },
      ]);

      const list = await service.getTeamLocations(supervisor);
      expect(list[0].locationStatus).toBe('LIVE');
    });

    it('should classify locationStatus as STALE when older than 5 minutes', async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        {
          id: 'u-3',
          name: 'Stale Coord',
          locationSharingEnabled: true,
          lastLocationAt: new Date(Date.now() - 10 * 60 * 1000), // 10 mins ago
        },
      ]);

      const list = await service.getTeamLocations(supervisor);
      expect(list[0].locationStatus).toBe('STALE');
    });

    it('reports the age of the position, so browsers need not trust their own clock', async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        { id: 'a', locationSharingEnabled: true, lastLocationAt: new Date(Date.now() - 90_000) },
        { id: 'b', locationSharingEnabled: true, lastLocationAt: null },
      ]);
      const [known, unknown] = await service.getTeamLocations(supervisor);
      expect(known.locationAgeMs).toBeGreaterThanOrEqual(90_000);
      expect(known.locationAgeMs).toBeLessThan(95_000);
      expect(unknown.locationAgeMs).toBeNull();
    });

    it('includes latest coordinates only when location sharing is enabled', async () => {
      mockPrisma.user.findMany.mockResolvedValue([
        {
          id: 'u-live',
          name: 'Live Coord',
          locationSharingEnabled: true,
          lastLocationAt: new Date(),
          locationHistory: [{ latitude: 12.97, longitude: 77.59, accuracy: 15 }],
        },
        {
          id: 'u-off',
          name: 'Off Coord',
          locationSharingEnabled: false,
          lastLocationAt: new Date(),
          locationHistory: [{ latitude: 12.97, longitude: 77.59, accuracy: 15 }],
        },
      ]);

      const list = await service.getTeamLocations(supervisor);
      expect(list[0]).toMatchObject({ lat: 12.97, lng: 77.59, accuracy: 15 });
      expect(list[1]).toMatchObject({ lat: null, lng: null, accuracy: null });
    });
  });

  describe('getUserLastLocation', () => {
    it('should throw ForbiddenException if viewer is not authorized by authService', async () => {
      mockAuthService.canViewUserLocation.mockResolvedValue(false);

      await expect(
        service.getUserLastLocation({ userId: 'other-coord' } as any, 'target-coord'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('answers 404 (not a fake "sharing disabled") for an unknown user', async () => {
      mockAuthService.canViewUserLocation.mockResolvedValue(true);
      mockPrisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getUserLastLocation(supervisor, 'ghost')).rejects.toThrow(NotFoundException);
    });
  });

  describe('getHierarchy', () => {
    /** Every query object nested in the args that loads a user (`subordinate` / `manager`). */
    function userLoads(node: unknown): any[] {
      if (typeof node !== 'object' || node === null) return [];
      return Object.entries(node).flatMap(([key, value]) => [
        ...(key === 'subordinate' || key === 'manager' ? [value] : []),
        ...userLoads(value),
      ]);
    }

    beforeEach(() => mockPrisma.userRelationship.findMany.mockResolvedValue([]));

    it('never loads a whole user row: the legacy passwordHash must not leave the server', async () => {
      await service.getHierarchy('boss-1');

      const loads = userLoads(mockPrisma.userRelationship.findMany.mock.calls[0][0]);
      expect(loads).toHaveLength(2); // direct reports + their reports
      for (const load of loads) {
        expect(load.select).toBeDefined(); // `include` or `true` would return every column
        expect(load.include).toBeUndefined();
        expect(load.select).not.toHaveProperty('passwordHash');
      }
    });

    it('walks DOWN the tree: the second level is the people each report manages', async () => {
      await service.getHierarchy('boss-1');

      const args = mockPrisma.userRelationship.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ managerUserId: 'boss-1' });

      // Resolve the nested relation against the Prisma schema; a mock cannot tell the directions apart.
      const nested = Object.keys(args.include.subordinate.select).find((k) => k.endsWith('Relations'));
      const model = (name: string) => Prisma.dmmf.datamodel.models.find((m) => m.name === name);
      const relationName = model('User')?.fields.find((f) => f.name === nested)?.relationName;
      const owner = model('UserRelationship')?.fields.find((f) => f.relationName === relationName);
      expect(owner?.relationFromFields).toEqual(['managerUserId']);
    });
  });
});

describe('UsersService - account provisioning', () => {
  let service: UsersService;
  let prisma: any;
  let tx: any;
  let supabase: any;

  beforeEach(() => {
    tx = {
      user: { create: vi.fn(async ({ data }: any) => ({ ...data, passwordHash: undefined })), update: vi.fn() },
      userRelationship: { create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma = {
      $transaction: vi.fn(async (callback: any) => callback(tx)),
      user: { findUnique: vi.fn().mockResolvedValue(null), count: vi.fn() },
    };
    supabase = {
      createUser: vi.fn().mockResolvedValue({ id: 'new-user-id' }),
      deleteUser: vi.fn().mockResolvedValue(undefined),
    };
    service = new UsersService(
      prisma,
      { canViewUserLocation: vi.fn() } as any,
      supabase,
      { announceSharing: vi.fn() } as any,
    );
  });

  describe('createUser', () => {
    it('creates a real Supabase identity and a profile with the SAME id', async () => {
      const result = await service.createUser(supervisor, {
        email: 'new@example.com',
        name: 'New Person',
        roles: [Role.STAFF],
        designations: ['COORDINATOR'],
      } as any);

      expect(supabase.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'new@example.com', emailConfirm: true }),
      );
      expect(tx.user.create.mock.calls[0][0].data).toMatchObject({
        id: 'new-user-id',
        email: 'new@example.com',
        roles: [Role.STAFF],
        designations: ['COORDINATOR'],
        passwordHash: '',
      });
      expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9]{16}$/);
      // The password handed to Supabase is the one returned to the caller, and only that.
      expect(supabase.createUser.mock.calls[0][0].password).toBe(result.temporaryPassword);
    });

    it('links the new user under the creator and writes an audit record', async () => {
      await service.createUser(supervisor, { email: 'a@example.com', name: 'A' } as any);

      expect(tx.userRelationship.create).toHaveBeenCalledWith({
        data: { managerUserId: 'sup-1', subordinateUserId: 'new-user-id', relationshipType: 'DIRECT_REPORT' },
      });
      expect(tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'USER_CREATED', actorId: 'sup-1', entityId: 'new-user-id' }),
      });
    });

    it('defaults to a STAFF account when no role is requested', async () => {
      await service.createUser(supervisor, { email: 'a@example.com', name: 'A' } as any);
      expect(tx.user.create.mock.calls[0][0].data.roles).toEqual([Role.STAFF]);
    });

    it('accepts the legacy single `role` field', async () => {
      await service.createUser(admin, { email: 'a@example.com', name: 'A', role: Role.SUPERVISOR } as any);
      expect(tx.user.create.mock.calls[0][0].data.roles).toEqual([Role.SUPERVISOR]);
    });

    it('privilege ceiling: a supervisor cannot mint another supervisor or an admin', async () => {
      for (const roles of [[Role.SUPERVISOR], [Role.ADMIN], [Role.STAFF, Role.ADMIN]]) {
        await expect(
          service.createUser(supervisor, { email: 'x@example.com', name: 'X', roles } as any),
        ).rejects.toThrow('You cannot grant a role at or above your own level');
      }
      expect(supabase.createUser).not.toHaveBeenCalled();
    });

    it('privilege ceiling: staff can never create STAFF-or-higher accounts', async () => {
      await expect(
        service.createUser(staff, { email: 'x@example.com', name: 'X', roles: [Role.STAFF] } as any),
      ).rejects.toThrow(ForbiddenException);
      expect(supabase.createUser).not.toHaveBeenCalled();
    });

    it('only admins hand out FACULTY / CORE / MANAGER', async () => {
      for (const designation of ['FACULTY', 'CORE', 'MANAGER']) {
        await expect(
          service.createUser(supervisor, { email: 'x@example.com', name: 'X', designations: [designation] } as any),
        ).rejects.toThrow('Only administrators can assign');
      }
      await expect(
        service.createUser(admin, { email: 'x@example.com', name: 'X', designations: ['MANAGER'] } as any),
      ).resolves.toBeDefined();
    });

    it('lets an admin pick the reporting manager, but ignores that field from anyone else', async () => {
      prisma.user.findUnique.mockImplementation(async ({ where }: any) =>
        where.id === 'mgr-9' ? { id: 'mgr-9', isActive: true } : null,
      );

      await service.createUser(admin, { email: 'a@example.com', name: 'A', reportingManagerId: 'mgr-9' } as any);
      expect(tx.userRelationship.create.mock.calls[0][0].data.managerUserId).toBe('mgr-9');

      await service.createUser(supervisor, { email: 'b@example.com', name: 'B', reportingManagerId: 'mgr-9' } as any);
      expect(tx.userRelationship.create.mock.calls[1][0].data.managerUserId).toBe('sup-1');
    });

    it('404s on an unknown or deactivated reporting manager', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'mgr-9', isActive: false });
      await expect(
        service.createUser(admin, { email: 'a@example.com', name: 'A', reportingManagerId: 'mgr-9' } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('409s on a duplicate email before touching Supabase', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'someone' });
      await expect(
        service.createUser(supervisor, { email: 'dup@example.com', name: 'D' } as any),
      ).rejects.toThrow(ConflictException);
      expect(supabase.createUser).not.toHaveBeenCalled();
    });

    it('rolls the Supabase identity back when the profile cannot be written', async () => {
      prisma.$transaction.mockRejectedValue(new Error('db down'));
      await expect(
        service.createUser(supervisor, { email: 'a@example.com', name: 'A' } as any),
      ).rejects.toThrow('db down');
      expect(supabase.deleteUser).toHaveBeenCalledWith('new-user-id');
    });

    it('maps a unique-constraint race to 409 and still rolls back', async () => {
      prisma.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      await expect(
        service.createUser(supervisor, { email: 'a@example.com', name: 'A' } as any),
      ).rejects.toThrow(ConflictException);
      expect(supabase.deleteUser).toHaveBeenCalledWith('new-user-id');
    });

    it('never returns the legacy password hash column', async () => {
      await service.createUser(supervisor, { email: 'a@example.com', name: 'A' } as any);
      const select = tx.user.create.mock.calls[0][0].select;
      expect(select.passwordHash).toBeUndefined();
      expect(select.email).toBe(true);
    });
  });

  describe('updateRolesAndDesignations', () => {
    it('requires roles and/or designations', async () => {
      await expect(service.updateRolesAndDesignations(admin, 'u-1', {} as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('404s for an unknown user', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        service.updateRolesAndDesignations(admin, 'ghost', { roles: [Role.STAFF] } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('refuses to demote the last active administrator', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'admin-1',
        roles: [Role.ADMIN],
        designations: [],
        isActive: true,
      });
      prisma.user.count.mockResolvedValue(0);

      await expect(
        service.updateRolesAndDesignations(admin, 'admin-1', { roles: [Role.STAFF] } as any),
      ).rejects.toThrow('Cannot remove the last active administrator');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('allows demoting an admin when another active admin remains, and audits old/new values', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'admin-2',
        roles: [Role.ADMIN],
        designations: ['MANAGER'],
        isActive: true,
      });
      prisma.user.count.mockResolvedValue(1);
      tx.user.update.mockResolvedValue({ id: 'admin-2', roles: [Role.STAFF], designations: ['MANAGER'] });

      await service.updateRolesAndDesignations(admin, 'admin-2', { roles: [Role.STAFF] } as any);

      expect(tx.user.update.mock.calls[0][0].data).toEqual({ roles: [Role.STAFF] });
      expect(tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'ROLES_CHANGED',
          actorId: 'admin-1',
          oldValues: { roles: [Role.ADMIN], designations: ['MANAGER'] },
          newValues: { roles: [Role.STAFF], designations: ['MANAGER'] },
        }),
      });
    });

    it('does not run the last-admin check when the ADMIN role is kept', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'admin-1',
        roles: [Role.ADMIN],
        designations: [],
        isActive: true,
      });
      tx.user.update.mockResolvedValue({ id: 'admin-1', roles: [Role.ADMIN], designations: ['MANAGER'] });

      await service.updateRolesAndDesignations(admin, 'admin-1', { designations: ['MANAGER'] } as any);
      expect(prisma.user.count).not.toHaveBeenCalled();
    });
  });
});

describe('generateTemporaryPassword', () => {
  it('is 16 characters from an unambiguous alphabet and mixes upper, lower and digits', () => {
    for (let i = 0; i < 200; i++) {
      const password = generateTemporaryPassword();
      expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9]{16}$/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/\d/);
    }
  });

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(500);
  });
});
