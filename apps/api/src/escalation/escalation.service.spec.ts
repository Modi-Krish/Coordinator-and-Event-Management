import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IssueStatus, IssueType, Prisma } from '@prisma/client';
import { ESCALATABLE_STATUSES, ESCALATION_SLA_MS, EscalationService } from './escalation.service';

const NOW = new Date('2026-06-01T12:00:00Z');

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'issue-1',
    title: 'Water leak',
    status: IssueStatus.IN_PROGRESS,
    type: IssueType.ISSUE,
    assignedTo: { name: 'Casey Coordinator', subordinateRelations: [{ managerUserId: 'mgr-1' }] },
    ...overrides,
  };
}

/** Which foreign key a `User` back-relation follows, read from the Prisma schema itself. */
function foreignKeyOf(userField: string): string | undefined {
  const model = (name: string) => Prisma.dmmf.datamodel.models.find((m) => m.name === name);
  const relationName = model('User')?.fields.find((f) => f.name === userField)?.relationName;
  return model('UserRelationship')?.fields.find((f) => f.relationName === relationName)
    ?.relationFromFields?.[0];
}

function build() {
  const tx: any = {
    issue: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'issue-1', status: IssueStatus.ESCALATED, attachments: [] }),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
  const prisma: any = {
    issue: { findMany: vi.fn().mockResolvedValue([]) },
    user: { findMany: vi.fn().mockResolvedValue([{ id: 'sup-1' }, { id: 'admin-1' }]) },
    $transaction: vi.fn(async (callback: any) => callback(tx)),
  };
  const notifications: any = { createNotification: vi.fn().mockResolvedValue({}) };
  const realtime: any = { emitIssueEvent: vi.fn() };
  const urls: any = { sign: vi.fn((u: string) => u) };
  const service = new EscalationService(prisma, notifications, realtime, urls);
  return { service, prisma, tx, notifications, realtime };
}

describe('EscalationService', () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  describe('which issues are picked up', () => {
    it('only considers genuinely open statuses — VERIFIED, RESOLVED, CLOSED, REJECTED, ESCALATED are never touched', async () => {
      await h.service.escalateOverdueIssues(NOW);

      const where = h.prisma.issue.findMany.mock.calls[0][0].where;
      expect(where.status.in).toEqual(ESCALATABLE_STATUSES);
      for (const status of [
        IssueStatus.VERIFIED,
        IssueStatus.RESOLVED,
        IssueStatus.CLOSED,
        IssueStatus.REJECTED,
        IssueStatus.ESCALATED,
      ]) {
        expect(where.status.in).not.toContain(status);
      }
    });

    it('escalates ISSUEs by age (2 h) and TASKs by deadline — not by creation time', async () => {
      await h.service.escalateOverdueIssues(NOW);

      const where = h.prisma.issue.findMany.mock.calls[0][0].where;
      expect(where.OR).toEqual([
        { type: IssueType.ISSUE, createdAt: { lt: new Date(NOW.getTime() - ESCALATION_SLA_MS) } },
        { type: IssueType.TASK, deadline: { lt: NOW } },
      ]);
    });

    it('does not require an assignee (unassigned issues are the neediest)', async () => {
      await h.service.escalateOverdueIssues(NOW);
      const where = h.prisma.issue.findMany.mock.calls[0][0].where;
      expect(JSON.stringify(where)).not.toContain('assignedToId');
    });

    // A mock returns whatever it is told to, so it cannot notice a relation that
    // points the wrong way (the job used to load the people the assignee MANAGES
    // and so never alerted the assignee's own manager). Check it against the schema.
    it('loads the managers of the assignee: rows in which the assignee is the subordinate', async () => {
      await h.service.escalateOverdueIssues(NOW);

      const assignee = h.prisma.issue.findMany.mock.calls[0][0].select.assignedTo.select;
      const relations = Object.keys(assignee).filter((key) => key !== 'name');
      expect(relations).toHaveLength(1);
      expect(foreignKeyOf(relations[0])).toBe('subordinateUserId');
      expect(assignee[relations[0]].select).toEqual({ managerUserId: true });
    });

    it('ignores deactivated managers, so the alert falls through to supervisors instead of nobody', async () => {
      await h.service.escalateOverdueIssues(NOW);
      const assignee = h.prisma.issue.findMany.mock.calls[0][0].select.assignedTo.select;
      expect(assignee.subordinateRelations.where).toEqual({ manager: { isActive: true } });
    });

    it('bounds the batch so one run cannot run away', async () => {
      await h.service.escalateOverdueIssues(NOW);
      expect(h.prisma.issue.findMany.mock.calls[0][0].take).toBe(100);
    });
  });

  describe('escalating one issue', () => {
    beforeEach(() => {
      h.prisma.issue.findMany.mockResolvedValue([candidate()]);
    });

    it('flips status conditionally, so a concurrent change or a second instance is a no-op', async () => {
      await h.service.escalateOverdueIssues(NOW);
      expect(h.tx.issue.updateMany).toHaveBeenCalledWith({
        where: { id: 'issue-1', status: IssueStatus.IN_PROGRESS },
        data: { status: IssueStatus.ESCALATED },
      });
    });

    it('is idempotent: if the conditional update matches nothing there are no side effects', async () => {
      h.tx.issue.updateMany.mockResolvedValue({ count: 0 });

      const escalated = await h.service.escalateOverdueIssues(NOW);

      expect(escalated).toBe(0);
      expect(h.tx.auditLog.create).not.toHaveBeenCalled();
      expect(h.realtime.emitIssueEvent).not.toHaveBeenCalled();
      expect(h.notifications.createNotification).not.toHaveBeenCalled();
    });

    it('records a system audit entry with the reason', async () => {
      await h.service.escalateOverdueIssues(NOW);
      expect(h.tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'ISSUE_ESCALATED',
          entityId: 'issue-1',
          actorId: null,
          oldValues: { status: IssueStatus.IN_PROGRESS },
          newValues: { status: IssueStatus.ESCALATED, reason: 'SLA_2H_EXCEEDED' },
        }),
      });
    });

    it('uses a different reason for an overdue task', async () => {
      h.prisma.issue.findMany.mockResolvedValue([candidate({ type: IssueType.TASK })]);
      await h.service.escalateOverdueIssues(NOW);
      expect(h.tx.auditLog.create.mock.calls[0][0].data.newValues.reason).toBe('TASK_OVERDUE');
    });

    it("notifies every one of the assignee's managers, not an arbitrary first one", async () => {
      h.prisma.issue.findMany.mockResolvedValue([
        candidate({
          assignedTo: {
            name: 'Casey',
            subordinateRelations: [{ managerUserId: 'mgr-1' }, { managerUserId: 'mgr-2' }, { managerUserId: 'mgr-1' }],
          },
        }),
      ]);
      await h.service.escalateOverdueIssues(NOW);

      const recipients = h.notifications.createNotification.mock.calls.map((c: any[]) => c[0].recipientId);
      expect(recipients).toEqual(['mgr-1', 'mgr-2']);
    });

    it('falls back to active supervisors/admins when the assignee has no manager', async () => {
      h.prisma.issue.findMany.mockResolvedValue([
        candidate({ assignedTo: { name: 'Casey', subordinateRelations: [] } }),
      ]);
      await h.service.escalateOverdueIssues(NOW);

      const recipients = h.notifications.createNotification.mock.calls.map((c: any[]) => c[0].recipientId);
      expect(recipients).toEqual(['sup-1', 'admin-1']);
    });

    it('escalates an UNASSIGNED issue to supervisors and says so', async () => {
      h.prisma.issue.findMany.mockResolvedValue([candidate({ status: IssueStatus.REPORTED, assignedTo: null })]);
      const escalated = await h.service.escalateOverdueIssues(NOW);

      expect(escalated).toBe(1);
      const first = h.notifications.createNotification.mock.calls[0][0];
      expect(first.recipientId).toBe('sup-1');
      expect(first.message).toContain('no assignee');
    });

    it('broadcasts the escalated issue to its audience rooms (not to everyone)', async () => {
      await h.service.escalateOverdueIssues(NOW);
      expect(h.realtime.emitIssueEvent).toHaveBeenCalledWith('issue:updated', expect.objectContaining({ id: 'issue-1' }));
    });
  });

  describe('failure isolation', () => {
    it('keeps the escalation when only the alerts fail', async () => {
      h.prisma.issue.findMany.mockResolvedValue([candidate()]);
      h.notifications.createNotification.mockRejectedValue(new Error('smtp down'));

      await expect(h.service.escalateOverdueIssues(NOW)).resolves.toBe(1);
      expect(h.tx.issue.updateMany).toHaveBeenCalled();
    });

    it('one bad row does not stop the rest of the batch', async () => {
      h.prisma.issue.findMany.mockResolvedValue([candidate({ id: 'bad' }), candidate({ id: 'good' })]);
      h.prisma.$transaction
        .mockRejectedValueOnce(new Error('deadlock'))
        .mockImplementationOnce(async (callback: any) => callback(h.tx));

      await expect(h.service.escalateOverdueIssues(NOW)).resolves.toBe(1);
    });

    it('the cron entry point never throws, so a DB outage cannot crash the process', async () => {
      h.prisma.issue.findMany.mockRejectedValue(new Error('connection terminated'));
      await expect(h.service.handleIssueEscalations()).resolves.toBeUndefined();
    });
  });
});
