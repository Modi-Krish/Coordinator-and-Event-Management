import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@prisma/client';
import { AuthorizationService } from './authorization.service';
import type { AuthUser } from './auth-user';

const u = (userId: string, roles: Role[], designations: string[] = []): AuthUser => ({
  userId,
  roles,
  designations,
});

const citizen = u('citizen-1', [Role.CITIZEN], ['STUDENT']);
const coordinator = u('coord-1', [Role.STAFF], ['COORDINATOR']);
const plainStaff = u('staff-1', [Role.STAFF]);
const intern = u('intern-1', [Role.STAFF], ['INTERN']);
const core = u('core-1', [Role.STAFF], ['CORE']);
const faculty = u('faculty-1', [Role.STAFF], ['FACULTY']);
const manager = u('manager-1', [Role.STAFF], ['MANAGER']);
const supervisor = u('sup-1', [Role.SUPERVISOR]);
const admin = u('admin-1', [Role.ADMIN]);

describe('AuthorizationService — issue visibility (single source of truth)', () => {
  let service: AuthorizationService;
  let prisma: any;
  /** manager → subordinates */
  let hierarchy: Record<string, string[]>;

  beforeEach(() => {
    hierarchy = { 'intern-1': ['coord-1', 'coord-2'], 'faculty-1': ['intern-1'], 'core-1': [] };
    prisma = {
      userRelationship: {
        findMany: vi.fn(async ({ where }: any) =>
          (hierarchy[where.managerUserId] ?? []).map((subordinateUserId) => ({ subordinateUserId })),
        ),
        findFirst: vi.fn(async ({ where }: any) =>
          (hierarchy[where.managerUserId] ?? []).includes(where.subordinateUserId) ? { id: 'rel' } : null,
        ),
      },
    };
    service = new AuthorizationService(prisma);
  });

  describe('getIssueVisibilityFilter', () => {
    it.each([
      ['a supervisor', supervisor],
      ['an admin', admin],
      ['a MANAGER-designation staff member', manager],
    ])('lets %s see everything (no filter)', async (_label, user) => {
      await expect(service.getIssueVisibilityFilter(user)).resolves.toBeNull();
      expect(prisma.userRelationship.findMany).not.toHaveBeenCalled();
    });

    it('limits a citizen to what they reported', async () => {
      await expect(service.getIssueVisibilityFilter(citizen)).resolves.toEqual({ reportedById: 'citizen-1' });
    });

    it('limits a coordinator or plain staff member to reported + assigned', async () => {
      for (const user of [coordinator, plainStaff]) {
        await expect(service.getIssueVisibilityFilter(user)).resolves.toEqual({
          OR: [{ assignedToId: user.userId }, { reportedById: user.userId }],
        });
      }
    });

    it('lets interns / core / faculty also see their direct reports\' work', async () => {
      await expect(service.getIssueVisibilityFilter(intern)).resolves.toEqual({
        OR: [
          { assignedToId: 'intern-1' },
          { reportedById: 'intern-1' },
          { assignedToId: { in: ['coord-1', 'coord-2'] } },
        ],
      });
      await expect(service.getIssueVisibilityFilter(faculty)).resolves.toEqual({
        OR: [{ assignedToId: 'faculty-1' }, { reportedById: 'faculty-1' }, { assignedToId: { in: ['intern-1'] } }],
      });
    });

    it('does not add an empty `in: []` clause for a manager with no reports', async () => {
      await expect(service.getIssueVisibilityFilter(core)).resolves.toEqual({
        OR: [{ assignedToId: 'core-1' }, { reportedById: 'core-1' }],
      });
    });

    it('ignores casing in designations', async () => {
      const lower = u('x', [Role.STAFF], ['manager']);
      await expect(service.getIssueVisibilityFilter(lower)).resolves.toBeNull();
    });
  });

  describe('canViewIssue agrees with the filter', () => {
    const issue = (reportedById: string, assignedToId: string | null) => ({ id: 'i', reportedById, assignedToId });

    it('MANAGER sees everything (this used to disagree with the list endpoint)', async () => {
      await expect(service.canViewIssue(manager, issue('someone', 'someone-else'))).resolves.toBe(true);
    });

    it('reporter and assignee can see; a stranger cannot', async () => {
      await expect(service.canViewIssue(citizen, issue('citizen-1', null))).resolves.toBe(true);
      await expect(service.canViewIssue(coordinator, issue('citizen-1', 'coord-1'))).resolves.toBe(true);
      await expect(service.canViewIssue(plainStaff, issue('citizen-1', 'coord-1'))).resolves.toBe(false);
      await expect(service.canViewIssue(citizen, issue('someone', null))).resolves.toBe(false);
    });

    it('an intern sees a direct report\'s issue but not a stranger\'s', async () => {
      await expect(service.canViewIssue(intern, issue('citizen-1', 'coord-1'))).resolves.toBe(true);
      await expect(service.canViewIssue(intern, issue('citizen-1', 'coord-9'))).resolves.toBe(false);
    });
  });

  describe('resolveIssueActors', () => {
    const issue = { reportedById: 'citizen-1', assignedToId: 'coord-1' };

    it('identifies the reporter', async () => {
      expect([...(await service.resolveIssueActors(citizen, issue))]).toEqual(['REPORTER']);
    });

    it('identifies the assignee', async () => {
      expect([...(await service.resolveIssueActors(coordinator, issue))]).toEqual(['ASSIGNEE']);
    });

    it('identifies a supervisor and an admin', async () => {
      expect((await service.resolveIssueActors(supervisor, issue)).has('SUPERVISOR')).toBe(true);
      expect((await service.resolveIssueActors(admin, issue)).has('SUPERVISOR')).toBe(true);
    });

    it('identifies the assignee\'s manager only through the hierarchy table', async () => {
      expect((await service.resolveIssueActors(intern, issue)).has('MANAGER')).toBe(true);
      expect((await service.resolveIssueActors(core, issue)).has('MANAGER')).toBe(false);
    });

    it('does not make a plain staff member a manager just because of a relationship row', async () => {
      hierarchy['staff-1'] = ['coord-1'];
      expect((await service.resolveIssueActors(plainStaff, issue)).has('MANAGER')).toBe(false);
    });

    it('gives a stranger no relationship at all', async () => {
      expect((await service.resolveIssueActors(plainStaff, issue)).size).toBe(0);
    });

    it('handles an unassigned issue', async () => {
      const actors = await service.resolveIssueActors(intern, { reportedById: 'citizen-1', assignedToId: null });
      expect(actors.size).toBe(0);
    });

    it('can hold several relationships at once (reporter who is also the assignee)', async () => {
      const both = await service.resolveIssueActors(coordinator, { reportedById: 'coord-1', assignedToId: 'coord-1' });
      expect([...both].sort()).toEqual(['ASSIGNEE', 'REPORTER']);
    });
  });

  describe('call policy', () => {
    beforeEach(() => {
      // faculty → intern → coordinators; staff-1 reports to nobody
      hierarchy['intern-1'] = ['coord-1'];
    });

    it('nobody can call themselves', async () => {
      await expect(service.canInitiateCall(supervisor, 'sup-1')).resolves.toBe(false);
    });

    it('supervisors, admins and managers can call anyone', async () => {
      for (const caller of [supervisor, admin, manager]) {
        await expect(service.canInitiateCall(caller, 'random-user')).resolves.toBe(true);
      }
    });

    it('a coordinator can call their own manager, and only them', async () => {
      await expect(service.canInitiateCall(coordinator, 'intern-1')).resolves.toBe(true);
      await expect(service.canInitiateCall(coordinator, 'faculty-1')).resolves.toBe(false);
      await expect(service.canInitiateCall(coordinator, 'citizen-1')).resolves.toBe(false);
    });

    it('a citizen cannot ring staff or other citizens (no call spam)', async () => {
      await expect(service.canInitiateCall(citizen, 'coord-1')).resolves.toBe(false);
      await expect(service.canInitiateCall(citizen, 'citizen-2')).resolves.toBe(false);
    });

    it('an intern can call their reports and their managers', async () => {
      hierarchy['faculty-1'] = ['intern-1'];
      await expect(service.canInitiateCall(intern, 'coord-1')).resolves.toBe(true);
      await expect(service.canInitiateCall(intern, 'faculty-1')).resolves.toBe(true);
      await expect(service.canInitiateCall(intern, 'stranger')).resolves.toBe(false);
    });

    it('signalling is allowed in both directions of an allowed call (so answers get through)', async () => {
      // coordinator may call intern; the intern's reply (answer/candidate) must be relayable.
      const target = { id: 'coord-1', roles: [Role.STAFF], designations: ['COORDINATOR'] };
      await expect(service.canSignal(intern, target)).resolves.toBe(true);
      await expect(
        service.canSignal(coordinator, { id: 'intern-1', roles: [Role.STAFF], designations: ['INTERN'] }),
      ).resolves.toBe(true);
    });

    it('the contact list holds exactly the people each user may call', async () => {
      hierarchy = { 'sup-1': ['faculty-1'], 'faculty-1': ['intern-1', 'staff-1'], 'intern-1': ['coord-1', 'coord-2'] };
      const everybody = [citizen, coordinator, plainStaff, intern, core, faculty, manager, supervisor, admin, u('coord-2', [Role.STAFF], ['COORDINATOR'])];
      const manages = (managerId: string, subordinateId: string) => (hierarchy[managerId] ?? []).includes(subordinateId);
      /** Evaluates the parts of a Prisma filter that the policy uses. */
      const matches = (person: string, where: any): boolean =>
        (!where.id || person !== where.id.not) &&
        (!where.managerRelations || manages(person, where.managerRelations.some.subordinateUserId)) &&
        (!where.subordinateRelations || manages(where.subordinateRelations.some.managerUserId, person)) &&
        (!where.OR || where.OR.some((part: any) => matches(person, part)));

      for (const caller of everybody) {
        const filter = service.getCallContactsFilter(caller);
        expect(filter.isActive).toBe(true);
        for (const other of everybody) {
          expect([caller.userId, other.userId, matches(other.userId, filter)]).toEqual([
            caller.userId,
            other.userId,
            await service.canInitiateCall(caller, other.userId),
          ]);
        }
      }
    });

    it('signalling is refused between unrelated users', async () => {
      await expect(
        service.canSignal(coordinator, { id: 'citizen-1', roles: [Role.CITIZEN], designations: ['STUDENT'] }),
      ).resolves.toBe(false);
    });
  });
});
