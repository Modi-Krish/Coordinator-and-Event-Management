import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { IssueStatus, IssueType, Priority, Role } from '@prisma/client';
import { IssuesService } from './issues.service.js';
import { AuthorizationService } from '../auth/authorization.service';

const COORDINATOR_IDS = ['coord-1', 'coord-2', 'coord-3'];

const citizen = { userId: 'citizen-1', roles: [Role.CITIZEN], designations: ['STUDENT'] };
const supervisor = { userId: 'sup-1', roles: [Role.SUPERVISOR], designations: [] as string[] };
const admin = { userId: 'admin-1', roles: [Role.ADMIN], designations: [] as string[] };
const coordinator = { userId: 'coord-1', roles: [Role.STAFF], designations: ['COORDINATOR'] };
const stranger = { userId: 'stranger-1', roles: [Role.STAFF], designations: [] as string[] };

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);

function core(overrides: Record<string, unknown> = {}) {
  return {
    id: 'issue-1',
    title: 'Broken light',
    type: IssueType.ISSUE,
    status: IssueStatus.ASSIGNED,
    priority: Priority.MEDIUM,
    reportedById: citizen.userId,
    assignedToId: coordinator.userId,
    restrictToRole: null,
    startedAt: null,
    ...overrides,
  };
}

/**
 * Builds an IssuesService on top of a hand-rolled Prisma double. `tx` is what
 * the service sees inside `$transaction`, `prisma` is everything outside it.
 */
function buildHarness(options: { realAuthorization?: boolean } = {}) {
  let cursor: string | null = null;
  let coordinators = COORDINATOR_IDS.map((id) => ({ id }));
  let sequence = 0;

  const tx: any = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: { findMany: vi.fn(async () => coordinators) },
    roundRobinCursor: {
      findUnique: vi.fn(async () => (cursor ? { poolKey: 'global', lastAssigneeId: cursor } : null)),
      upsert: vi.fn(async ({ update }: any) => {
        cursor = update.lastAssigneeId;
        return { poolKey: 'global', lastAssigneeId: cursor };
      }),
    },
    issue: {
      create: vi.fn(async ({ data }: any) => ({
        id: `issue-${++sequence}`,
        ...data,
        reportedBy: { id: data.reportedById },
        assignedTo: data.assignedToId ? { id: data.assignedToId } : null,
        attachments: [],
      })),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    },
    issueStatusHistory: { create: vi.fn().mockResolvedValue({}), deleteMany: vi.fn().mockResolvedValue({}) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    issueAttachment: { deleteMany: vi.fn().mockResolvedValue({}) },
    notification: { deleteMany: vi.fn().mockResolvedValue({}) },
  };

  const prisma: any = {
    $transaction: vi.fn(async (callback: any) => callback(tx)),
    user: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    userRelationship: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    issue: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      findUniqueOrThrow: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
    },
    issueAttachment: {
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    issueStatusHistory: { findMany: vi.fn().mockResolvedValue([]) },
  };

  const notifications: any = { createNotification: vi.fn().mockResolvedValue({ id: 'n-1' }) };
  const realtime: any = {
    emitIssueEvent: vi.fn(),
    emitIssueDeleted: vi.fn(),
    emitIssueWithdrawn: vi.fn(),
  };
  const storage: any = {
    uploadFile: vi.fn().mockResolvedValue('/uploads/issues/issue-1/file.jpg'),
    deleteFile: vi.fn().mockResolvedValue(undefined),
  };
  const urls: any = { sign: vi.fn((url: string) => `${url}?signed`) };

  const authorization: any = options.realAuthorization
    ? new AuthorizationService(prisma)
    : {
        canAssignTask: vi.fn(),
        canAssignIssue: vi.fn(),
        canVerifyIssue: vi.fn().mockReturnValue(true),
        getIssueVisibilityFilter: vi.fn().mockResolvedValue(null),
        resolveIssueActors: vi.fn().mockResolvedValue(new Set(['SUPERVISOR'])),
      };

  // Default: the assignee exists and is a valid staff member.
  prisma.user.findUnique.mockImplementation(async ({ where }: any) => ({
    id: where.id,
    isActive: true,
    roles: [Role.STAFF],
  }));

  const service = new IssuesService(prisma, notifications, realtime, authorization, storage, urls);

  return {
    service,
    prisma,
    tx,
    notifications,
    realtime,
    storage,
    urls,
    authorization,
    setCoordinators: (ids: string[]) => {
      coordinators = ids.map((id) => ({ id }));
    },
    setCursor: (id: string | null) => {
      cursor = id;
    },
    getCursor: () => cursor,
  };
}

/** Makes the post-mutation reload inside the transaction return a list-shaped issue. */
function reloadReturns(h: ReturnType<typeof buildHarness>, issue: Record<string, unknown>) {
  h.tx.issue.findUniqueOrThrow.mockResolvedValue({ attachments: [], ...issue });
}

describe('IssuesService', () => {
  let h: ReturnType<typeof buildHarness>;

  beforeEach(() => {
    h = buildHarness();
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('round-robin assignment', () => {
    it('cycles through 3 coordinators: 1 → 2 → 3 → 1 → 2 → 3', async () => {
      const assigned: Array<string | null> = [];
      for (let i = 1; i <= 6; i++) {
        const issue = await h.service.reportIssue(citizen, { title: `Issue ${i}` });
        expect(issue.status).toBe(IssueStatus.ASSIGNED);
        assigned.push(issue.assignedToId);
      }
      expect(assigned).toEqual(['coord-1', 'coord-2', 'coord-3', 'coord-1', 'coord-2', 'coord-3']);
    });

    it('takes the advisory lock and creates the issue in the SAME transaction', async () => {
      await h.service.reportIssue(citizen, { title: 'Pothole' });

      expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(h.tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(h.tx.issue.create).toHaveBeenCalledTimes(1);
      expect(h.tx.issueStatusHistory.create).toHaveBeenCalledTimes(1);
      expect(h.tx.auditLog.create).toHaveBeenCalledTimes(1);
      // The cursor and the issue are written together, never on the bare client.
      expect(h.prisma.issue.create).toBeUndefined();
    });

    it('continues after the cursor when the last assignee was deactivated (no restart at index 0)', async () => {
      h.setCursor('coord-2');
      h.setCoordinators(['coord-1', 'coord-3']); // coord-2 is gone

      const issue = await h.service.reportIssue(citizen, { title: 'Leak' });

      expect(issue.assignedToId).toBe('coord-3');
      expect(h.getCursor()).toBe('coord-3');
    });

    it('wraps around to the first coordinator after the last id', async () => {
      h.setCursor('coord-3');
      const issue = await h.service.reportIssue(citizen, { title: 'Wrap' });
      expect(issue.assignedToId).toBe('coord-1');
    });

    it('leaves the issue REPORTED and alerts supervisors when no coordinator exists', async () => {
      h.setCoordinators([]);
      h.prisma.user.findMany.mockResolvedValue([{ id: 'sup-1' }, { id: 'admin-1' }]);

      const issue = await h.service.reportIssue(citizen, { title: 'Nobody home' });

      expect(issue.assignedToId).toBeNull();
      expect(issue.status).toBe(IssueStatus.REPORTED);
      expect(h.getCursor()).toBeNull();
      expect(h.notifications.createNotification).toHaveBeenCalledTimes(2);
      expect(h.notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: 'sup-1', type: 'ISSUE_UNASSIGNED' }),
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('creation & direct assignment', () => {
    it('always creates type=ISSUE for POST /issues, whatever the client sent', async () => {
      await h.service.reportIssue(citizen, { title: 'x', type: 'TASK', restrictToRole: 'ADMIN' } as any);
      const data = h.tx.issue.create.mock.calls[0][0].data;
      expect(data.type).toBe(IssueType.ISSUE);
      expect(data.restrictToRole).toBeNull();
    });

    it('assigns directly when an authorised user names an assignee, without touching the cursor', async () => {
      const faculty = { userId: 'faculty-1', roles: [Role.STAFF], designations: ['FACULTY'] };

      const issue = await h.service.reportIssue(faculty, {
        title: 'Direct',
        assignedToId: 'core-member-1',
      });

      expect(h.authorization.canAssignIssue).toHaveBeenCalledWith(faculty, 'core-member-1');
      expect(issue.assignedToId).toBe('core-member-1');
      expect(issue.status).toBe(IssueStatus.ASSIGNED);
      expect(h.tx.$executeRaw).not.toHaveBeenCalled();
      expect(h.getCursor()).toBeNull();
    });

    it('uses the task assignment matrix (canAssignTask) for tasks, and surfaces its refusal', async () => {
      h.authorization.canAssignTask.mockRejectedValue(
        new ForbiddenException('Faculty can only assign tasks to Interns, Core Members, or Coordinators.'),
      );
      const faculty = { userId: 'faculty-1', roles: [Role.STAFF], designations: ['FACULTY'] };

      await expect(
        h.service.createTask(faculty, { title: 'T', assignedToId: 'someone' }),
      ).rejects.toThrow(ForbiddenException);
      expect(h.authorization.canAssignTask).toHaveBeenCalledWith(faculty, 'someone');
      expect(h.authorization.canAssignIssue).not.toHaveBeenCalled();
      expect(h.tx.issue.create).not.toHaveBeenCalled();
    });

    it('does not round-robin tasks; an unassigned task stays REPORTED', async () => {
      const task = await h.service.createTask(supervisor, { title: 'Unassigned task' });
      expect(task.type).toBe(IssueType.TASK);
      expect(task.status).toBe(IssueStatus.REPORTED);
      expect(h.tx.$executeRaw).not.toHaveBeenCalled();
    });

    it.each([
      ['does not exist', null, NotFoundException],
      ['is deactivated', { id: 'x', isActive: false, roles: [Role.STAFF] }, BadRequestException],
      ['is only a citizen', { id: 'x', isActive: true, roles: [Role.CITIZEN] }, BadRequestException],
    ])('rejects an assignee that %s before anything is written', async (_label, row, error) => {
      h.prisma.user.findUnique.mockResolvedValue(row);
      await expect(
        h.service.reportIssue(supervisor, { title: 'x', assignedToId: 'x' }),
      ).rejects.toThrow(error as any);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('does not fail a committed report when a notification or broadcast throws', async () => {
      h.notifications.createNotification.mockRejectedValue(new Error('smtp down'));
      h.realtime.emitIssueEvent.mockImplementation(() => {
        throw new Error('socket down');
      });
      await expect(h.service.reportIssue(citizen, { title: 'Still saved' })).resolves.toBeDefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('reads are visibility-scoped (no IDOR)', () => {
    it('returns 404 for an issue outside the caller\'s visibility', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(null);
      await expect(h.service.getIssueById(citizen, 'someone-elses')).rejects.toThrow(NotFoundException);
    });

    it('ANDs the visibility filter into the query', async () => {
      h.authorization.getIssueVisibilityFilter.mockResolvedValue({ reportedById: citizen.userId });
      h.prisma.issue.findFirst.mockResolvedValue(null);

      await h.service.getIssueById(citizen, 'issue-1').catch(() => undefined);

      expect(h.prisma.issue.findFirst.mock.calls[0][0].where).toEqual({
        AND: [{ id: 'issue-1' }, { reportedById: citizen.userId }],
      });
    });

    it('applies the same filter to the list, and caps the page size', async () => {
      h.authorization.getIssueVisibilityFilter.mockResolvedValue({ reportedById: citizen.userId });
      await h.service.getIssues(citizen, { type: IssueType.ISSUE });

      const args = h.prisma.issue.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        AND: [{ type: IssueType.ISSUE }, { reportedById: citizen.userId }],
      });
      expect(args.take).toBe(500);
    });

    it('does not leak history of an invisible issue', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(null);
      await expect(h.service.getIssueHistory(citizen, 'x')).rejects.toThrow(NotFoundException);
      expect(h.prisma.issueStatusHistory.findMany).not.toHaveBeenCalled();
    });

    it('hands out signed attachment URLs and plain-number sizes', async () => {
      h.prisma.issue.findFirst.mockResolvedValue({
        ...core(),
        attachments: [{ id: 'a1', fileUrl: '/uploads/issues/issue-1/a.jpg', fileSize: BigInt(1234) }],
      });
      const issue = await h.service.getIssueById(supervisor, 'issue-1');
      expect(issue.attachments[0].fileUrl).toBe('/uploads/issues/issue-1/a.jpg?signed');
      expect(issue.attachments[0].fileSize).toBe(1234);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('status transitions', () => {
    beforeEach(() => {
      h = buildHarness({ realAuthorization: true });
    });

    const setIssue = (overrides: Record<string, unknown>) => {
      const issue = core(overrides);
      h.prisma.issue.findFirst.mockResolvedValue(issue);
      reloadReturns(h, issue);
      return issue;
    };

    it('lets the assignee walk ASSIGNED → ACCEPTED → IN_PROGRESS → RESOLVED', async () => {
      for (const [from, to] of [
        [IssueStatus.ASSIGNED, IssueStatus.ACCEPTED],
        [IssueStatus.ACCEPTED, IssueStatus.IN_PROGRESS],
        [IssueStatus.IN_PROGRESS, IssueStatus.RESOLVED],
      ] as const) {
        setIssue({ status: from });
        await expect(h.service.updateIssueStatus(coordinator, 'issue-1', { status: to })).resolves.toBeDefined();
      }
    });

    it('stamps milestone timestamps and writes history + audit inside one transaction', async () => {
      setIssue({ status: IssueStatus.IN_PROGRESS });
      await h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.RESOLVED, remarks: 'done' });

      const update = h.tx.issue.updateMany.mock.calls[0][0];
      expect(update.where).toEqual({ id: 'issue-1', status: IssueStatus.IN_PROGRESS });
      expect(update.data.status).toBe(IssueStatus.RESOLVED);
      expect(update.data.resolvedAt).toBeInstanceOf(Date);
      expect(h.tx.issueStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          oldStatus: IssueStatus.IN_PROGRESS,
          newStatus: IssueStatus.RESOLVED,
          remarks: 'done',
          changedById: coordinator.userId,
        }),
      });
      expect(h.tx.auditLog.create).toHaveBeenCalledTimes(1);
    });

    it('records a start time for an issue that was escalated before anyone started it', async () => {
      const startedAt = new Date('2026-01-01T08:00:00Z');

      setIssue({ status: IssueStatus.ESCALATED, startedAt: null });
      await h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.IN_PROGRESS });
      expect(h.tx.issue.updateMany.mock.calls[0][0].data.startedAt).toBeInstanceOf(Date);

      setIssue({ status: IssueStatus.ESCALATED, startedAt });
      await h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.IN_PROGRESS });
      expect(h.tx.issue.updateMany.mock.calls[1][0].data).not.toHaveProperty('startedAt');

      // The decision depends on the stored value, so the query has to load it.
      expect(h.prisma.issue.findFirst.mock.calls[0][0].select.startedAt).toBe(true);
    });

    it('does NOT let the reporter close their own issue (409: no such transition)', async () => {
      setIssue({ status: IssueStatus.ASSIGNED });
      await expect(
        h.service.updateIssueStatus(citizen, 'issue-1', { status: IssueStatus.CLOSED }),
      ).rejects.toThrow(ConflictException);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('does NOT let the reporter resolve their own issue', async () => {
      setIssue({ status: IssueStatus.ASSIGNED });
      await expect(
        h.service.updateIssueStatus(citizen, 'issue-1', { status: IssueStatus.IN_PROGRESS }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('BR-ISSUE-02: only a supervisor/admin may verify (403 with the specific message)', async () => {
      setIssue({ status: IssueStatus.RESOLVED });
      await expect(
        h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.VERIFIED }),
      ).rejects.toThrow('Only supervisors or admins can verify issues');
      await expect(
        h.service.updateIssueStatus(citizen, 'issue-1', { status: IssueStatus.VERIFIED }),
      ).rejects.toThrow('Only supervisors or admins can verify issues');
    });

    it('lets a supervisor verify then close', async () => {
      setIssue({ status: IssueStatus.RESOLVED });
      await expect(
        h.service.updateIssueStatus(supervisor, 'issue-1', { status: IssueStatus.VERIFIED }),
      ).resolves.toBeDefined();
      setIssue({ status: IssueStatus.VERIFIED });
      await expect(
        h.service.updateIssueStatus(supervisor, 'issue-1', { status: IssueStatus.CLOSED }),
      ).resolves.toBeDefined();
    });

    it('cannot skip verification: a coordinator cannot close a RESOLVED issue', async () => {
      setIssue({ status: IssueStatus.RESOLVED });
      await expect(
        h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.CLOSED }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('treats CLOSED and REJECTED as terminal, even for admins', async () => {
      for (const status of [IssueStatus.CLOSED, IssueStatus.REJECTED]) {
        setIssue({ status });
        await expect(
          h.service.updateIssueStatus(admin, 'issue-1', { status: IssueStatus.IN_PROGRESS }),
        ).rejects.toThrow(ConflictException);
      }
    });

    it('rejects a no-op change', async () => {
      setIssue({ status: IssueStatus.ASSIGNED });
      await expect(
        h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.ASSIGNED }),
      ).rejects.toThrow(ConflictException);
    });

    it('forbids a user with no relationship to the issue (visible but not a participant)', async () => {
      setIssue({ status: IssueStatus.ASSIGNED });
      await expect(
        h.service.updateIssueStatus(stranger, 'issue-1', { status: IssueStatus.ACCEPTED }),
      ).rejects.toThrow('Not authorized to update this issue.');
    });

    it('returns 409 when the status changed under us (lost update protection)', async () => {
      setIssue({ status: IssueStatus.ASSIGNED });
      h.tx.issue.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.ACCEPTED }),
      ).rejects.toThrow(ConflictException);
      expect(h.tx.issueStatusHistory.create).not.toHaveBeenCalled();
    });

    it('enforces restrictToRole (BR-ISSUE-04) but lets ADMIN through', async () => {
      setIssue({ status: IssueStatus.RESOLVED, restrictToRole: Role.SUPERVISOR });
      await expect(
        h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.IN_PROGRESS }),
      ).rejects.toThrow('restricted to SUPERVISOR');
      await expect(
        h.service.updateIssueStatus(admin, 'issue-1', { status: IssueStatus.VERIFIED }),
      ).resolves.toBeDefined();
    });

    it('broadcasts only after the transaction and notifies the other participants', async () => {
      setIssue({ status: IssueStatus.IN_PROGRESS });
      await h.service.updateIssueStatus(coordinator, 'issue-1', { status: IssueStatus.RESOLVED });

      expect(h.realtime.emitIssueEvent).toHaveBeenCalledWith('issue:updated', expect.objectContaining({ id: 'issue-1' }));
      // The actor (coordinator) is not notified of their own action; the reporter is.
      expect(h.notifications.createNotification).toHaveBeenCalledTimes(1);
      expect(h.notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ recipientId: citizen.userId, type: 'ISSUE_RESOLVED' }),
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('assignment of existing issues', () => {
    beforeEach(() => {
      h.authorization.getIssueVisibilityFilter.mockResolvedValue(null);
    });

    it.each([IssueStatus.RESOLVED, IssueStatus.VERIFIED, IssueStatus.CLOSED, IssueStatus.REJECTED])(
      'refuses to (re)assign an issue that is %s — no silent reopening',
      async (status) => {
        h.prisma.issue.findFirst.mockResolvedValue(core({ status }));
        await expect(
          h.service.assignIssue(supervisor, 'issue-1', { assigneeId: 'coord-2' }),
        ).rejects.toThrow(ConflictException);
        expect(h.prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('uses the task matrix for tasks and the issue rule for issues', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ type: IssueType.TASK, status: IssueStatus.REPORTED, assignedToId: null }));
      reloadReturns(h, core({ type: IssueType.TASK }));
      await h.service.assignIssue(supervisor, 'issue-1', { assigneeId: 'coord-2' });
      expect(h.authorization.canAssignTask).toHaveBeenCalledWith(supervisor, 'coord-2');

      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.REPORTED, assignedToId: null }));
      await h.service.assignIssue(supervisor, 'issue-1', { assigneeId: 'coord-2' });
      expect(h.authorization.canAssignIssue).toHaveBeenCalledWith(supervisor, 'coord-2');
    });

    it('records the previous assignee, audits, and tells both people', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.IN_PROGRESS, assignedToId: 'coord-1' }));
      reloadReturns(h, core({ assignedToId: 'coord-2' }));

      await h.service.assignIssue(supervisor, 'issue-1', { assigneeId: 'coord-2', remarks: 'rebalance' });

      expect(h.tx.issueStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          previousAssigneeId: 'coord-1',
          newAssigneeId: 'coord-2',
          assignmentMethod: 'MANUAL_REASSIGN',
          oldStatus: IssueStatus.IN_PROGRESS,
          newStatus: IssueStatus.ASSIGNED,
        }),
      });
      const recipients = h.notifications.createNotification.mock.calls.map((c: any[]) => c[0].recipientId);
      expect(recipients).toEqual(['coord-2', 'coord-1']);
      // Those who may see it get the update; whoever lost access is only told to drop it.
      expect(h.realtime.emitIssueEvent).toHaveBeenCalledWith(
        'issue:updated',
        expect.objectContaining({ assignedToId: 'coord-2' }),
      );
      expect(h.realtime.emitIssueWithdrawn).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'issue-1', assignedToId: 'coord-2' }),
        'coord-1',
      );
    });

    it('withdraws nothing on a first assignment', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.REPORTED, assignedToId: null }));
      reloadReturns(h, core({ assignedToId: 'coord-2' }));

      await h.service.assignIssue(supervisor, 'issue-1', { assigneeId: 'coord-2' });

      expect(h.realtime.emitIssueEvent).toHaveBeenCalledWith('issue:updated', expect.anything());
      expect(h.realtime.emitIssueWithdrawn).not.toHaveBeenCalled();
    });

    it('rejects re-assigning to the current assignee', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.ASSIGNED, assignedToId: 'coord-1' }));
      await expect(
        h.service.assignIssue(supervisor, 'issue-1', { assigneeId: 'coord-1' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('priority', () => {
    beforeEach(() => {
      h = buildHarness({ realAuthorization: true });
    });

    it('is refused for a STAFF user with no relationship to the issue', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core());
      await expect(
        h.service.updateIssuePriority(stranger, 'issue-1', { priority: Priority.CRITICAL }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('is refused for the reporter (they can describe, not triage)', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core());
      await expect(
        h.service.updateIssuePriority(citizen, 'issue-1', { priority: Priority.CRITICAL }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('is refused on closed or rejected issues', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.CLOSED }));
      await expect(
        h.service.updateIssuePriority(supervisor, 'issue-1', { priority: Priority.HIGH }),
      ).rejects.toThrow(ConflictException);
    });

    it('is allowed for the assignee and audited', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core());
      h.prisma.issue.findUniqueOrThrow.mockResolvedValue({ ...core(), priority: Priority.HIGH, attachments: [] });

      await h.service.updateIssuePriority(coordinator, 'issue-1', { priority: Priority.HIGH });

      expect(h.tx.issue.update).toHaveBeenCalledWith({ where: { id: 'issue-1' }, data: { priority: Priority.HIGH } });
      expect(h.tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'PRIORITY_CHANGED' }),
      });
      expect(h.realtime.emitIssueEvent).toHaveBeenCalled();
    });

    it('is a quiet no-op when the priority is unchanged', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ priority: Priority.HIGH }));
      h.prisma.issue.findUniqueOrThrow.mockResolvedValue({ ...core({ priority: Priority.HIGH }), attachments: [] });

      await h.service.updateIssuePriority(supervisor, 'issue-1', { priority: Priority.HIGH });

      expect(h.prisma.$transaction).not.toHaveBeenCalled();
      expect(h.realtime.emitIssueEvent).not.toHaveBeenCalled();
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('deletion', () => {
    beforeEach(() => {
      h = buildHarness({ realAuthorization: true });
    });

    it('lets a reporter withdraw an untouched report', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.ASSIGNED }));
      await expect(h.service.deleteIssue(citizen, 'issue-1')).resolves.toEqual({ success: true });
      expect(h.realtime.emitIssueDeleted).toHaveBeenCalledWith(expect.objectContaining({ id: 'issue-1' }));
    });

    it('stops a reporter deleting work that has started', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.IN_PROGRESS }));
      await expect(h.service.deleteIssue(citizen, 'issue-1')).rejects.toThrow(ForbiddenException);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('stops supervisors deleting verified/closed work; only admins may', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.VERIFIED }));
      await expect(h.service.deleteIssue(supervisor, 'issue-1')).rejects.toThrow(ForbiddenException);
      await expect(h.service.deleteIssue(admin, 'issue-1')).resolves.toEqual({ success: true });
    });

    it('deletes atomically, audits a snapshot, and removes the stored files afterwards', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.IN_PROGRESS }));
      h.prisma.issueAttachment.findMany.mockResolvedValue([{ fileUrl: '/uploads/issues/issue-1/a.jpg' }]);

      await h.service.deleteIssue(supervisor, 'issue-1');

      expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(h.tx.issue.delete).toHaveBeenCalledWith({ where: { id: 'issue-1' } });
      expect(h.tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'ISSUE_DELETED',
          oldValues: expect.objectContaining({ title: 'Broken light', attachmentCount: 1 }),
        }),
      });
      expect(h.storage.deleteFile).toHaveBeenCalledWith('/uploads/issues/issue-1/a.jpg');
    });

    it('does not reveal or delete an issue the caller cannot see', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(null);
      await expect(h.service.deleteIssue(stranger, 'issue-1')).rejects.toThrow(NotFoundException);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('attachments', () => {
    beforeEach(() => {
      h = buildHarness({ realAuthorization: true });
      h.prisma.issue.findFirst.mockResolvedValue(core());
      h.prisma.issue.findUniqueOrThrow.mockResolvedValue({ ...core(), attachments: [] });
      h.prisma.issueAttachment.create.mockImplementation(async ({ data }: any) => ({
        id: 'att-1',
        ...data,
        fileSize: BigInt(data.fileSize),
      }));
    });

    const file = (buffer: Buffer, extra: Record<string, unknown> = {}) =>
      ({ buffer, size: buffer.length, originalname: 'evil.html', mimetype: 'text/html', ...extra }) as any;

    it('requires a file (400, not a TypeError 500)', async () => {
      await expect(h.service.uploadAttachment(citizen, 'issue-1', undefined)).rejects.toThrow(BadRequestException);
    });

    it('rejects content that is not an allowed image/video, whatever the name or MIME type claims', async () => {
      const html = Buffer.from('<html><script>alert(1)</script></html>');
      await expect(
        h.service.uploadAttachment(citizen, 'issue-1', file(html, { originalname: 'cat.png', mimetype: 'image/png' })),
      ).rejects.toThrow(UnsupportedMediaTypeException);
      expect(h.storage.uploadFile).not.toHaveBeenCalled();
    });

    it('stores a validated file under a server-chosen name and returns a signed URL', async () => {
      const result = await h.service.uploadAttachment(
        citizen,
        'issue-1',
        file(JPEG, { originalname: '../../etc/passwd', mimetype: 'application/x-evil' }),
      );

      const [stored, subPath] = h.storage.uploadFile.mock.calls[0];
      expect(subPath).toBe('issues/issue-1');
      expect(stored.originalname).toBe('upload.jpg');
      expect(stored.mimetype).toBe('image/jpeg');
      expect(result.fileUrl).toBe('/uploads/issues/issue-1/file.jpg?signed');
      expect(result.fileSize).toBe(JPEG.length);
    });

    it('removes the stored file when the database row cannot be written', async () => {
      h.prisma.issueAttachment.create.mockRejectedValue(new Error('db down'));
      await expect(h.service.uploadAttachment(citizen, 'issue-1', file(JPEG))).rejects.toThrow('db down');
      expect(h.storage.deleteFile).toHaveBeenCalledWith('/uploads/issues/issue-1/file.jpg');
    });

    it('is refused for a user who is not a participant', async () => {
      await expect(h.service.uploadAttachment(stranger, 'issue-1', file(JPEG))).rejects.toThrow(ForbiddenException);
    });

    it('is refused on closed issues and when the per-issue cap is reached', async () => {
      h.prisma.issue.findFirst.mockResolvedValue(core({ status: IssueStatus.CLOSED }));
      await expect(h.service.uploadAttachment(citizen, 'issue-1', file(JPEG))).rejects.toThrow(ConflictException);

      h.prisma.issue.findFirst.mockResolvedValue(core());
      h.prisma.issueAttachment.count.mockResolvedValue(20);
      await expect(h.service.uploadAttachment(citizen, 'issue-1', file(JPEG))).rejects.toThrow(ConflictException);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('dashboard stats', () => {
    it('counts only what the caller may see and excludes terminal states from open counts', async () => {
      h.authorization.getIssueVisibilityFilter.mockResolvedValue({ reportedById: citizen.userId });
      await h.service.getDashboardStats(citizen);

      const firstWhere = h.prisma.issue.count.mock.calls[0][0].where;
      expect(firstWhere).toEqual({ AND: [{ type: IssueType.ISSUE }, { reportedById: citizen.userId }] });

      const openWhere = h.prisma.issue.count.mock.calls[1][0].where;
      expect(openWhere.status.in).toContain(IssueStatus.ASSIGNED);
      expect(openWhere.status.in).not.toContain(IssueStatus.VERIFIED);
      expect(openWhere.status.in).not.toContain(IssueStatus.REJECTED);
    });

    it('a rejected task is not overdue, and a closed issue without assignee is not waiting for one', async () => {
      await h.service.getDashboardStats(citizen);
      const wheres = h.prisma.issue.count.mock.calls.map(([arg]: any) => arg.where);

      const overdue = wheres.find((w: any) => w.deadline);
      const unassigned = wheres.find((w: any) => w.assignedToId === null);
      for (const where of [overdue, unassigned]) {
        for (const done of [IssueStatus.REJECTED, IssueStatus.RESOLVED, IssueStatus.VERIFIED, IssueStatus.CLOSED]) {
          expect(where.status.in).not.toContain(done);
        }
        expect(where.status.in).toContain(IssueStatus.ESCALATED);
      }
    });
  });
});
