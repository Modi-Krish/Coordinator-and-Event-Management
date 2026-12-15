import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { IssueStatus, IssueType, Role } from '@prisma/client';
import { ISSUE_LIST_INCLUDE, presentIssue } from '../issues/issue-presenter';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { AttachmentUrlService } from '../storage/attachment-url.service';

/** Unresolved issues older than this are escalated (BR-ESCALATE-01). */
export const ESCALATION_SLA_MS = 2 * 60 * 60 * 1000;

/**
 * Only work that is genuinely still open can be escalated. A positive list (not
 * "everything except…") so that VERIFIED, CLOSED, REJECTED, RESOLVED and
 * already-ESCALATED issues can never be touched.
 */
export const ESCALATABLE_STATUSES: IssueStatus[] = [
  IssueStatus.REPORTED,
  IssueStatus.RECEIVED,
  IssueStatus.ASSIGNED,
  IssueStatus.ACCEPTED,
  IssueStatus.IN_PROGRESS,
];

const MAX_PER_RUN = 100;

@Injectable()
export class EscalationService {
  private readonly logger = new Logger(EscalationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly realtimeGateway: RealtimeGateway,
    private readonly attachmentUrls: AttachmentUrlService,
  ) {}

  /** Every 30 minutes. A failed run is logged and retried on the next tick; it can never crash the process. */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async handleIssueEscalations(): Promise<void> {
    try {
      const escalated = await this.escalateOverdueIssues();
      if (escalated > 0) this.logger.log(`Escalated ${escalated} issue(s)`);
    } catch (err) {
      this.logger.error(`Escalation run failed: ${(err as Error).message}`);
    }
  }

  /**
   * ISSUEs escalate when unresolved for 2 h after creation; TASKs when their
   * deadline has passed. Unassigned work is included — it is the neediest.
   * Idempotent and safe on several instances: each flip is conditional on the
   * status that was read, so a second runner finds nothing left to do.
   */
  async escalateOverdueIssues(now: Date = new Date()): Promise<number> {
    const slaCutoff = new Date(now.getTime() - ESCALATION_SLA_MS);

    const candidates = await this.prisma.issue.findMany({
      where: {
        status: { in: ESCALATABLE_STATUSES },
        OR: [
          { type: IssueType.ISSUE, createdAt: { lt: slaCutoff } },
          { type: IssueType.TASK, deadline: { lt: now } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_PER_RUN,
      select: {
        id: true,
        title: true,
        status: true,
        type: true,
        assignedTo: {
          select: {
            name: true,
            // Mind the schema's naming: `subordinateRelations` are the rows in which
            // this user IS the subordinate, i.e. the ones that name their managers.
            // (`managerRelations` would list the people the assignee manages.)
            subordinateRelations: {
              where: { manager: { isActive: true } },
              select: { managerUserId: true },
            },
          },
        },
      },
    });

    let escalated = 0;
    for (const candidate of candidates) {
      try {
        if (await this.escalateOne(candidate)) escalated += 1;
      } catch (err) {
        // One bad row must not stop the rest of the batch.
        this.logger.error(`Could not escalate issue ${candidate.id}: ${(err as Error).message}`);
      }
    }
    return escalated;
  }

  private async escalateOne(candidate: {
    id: string;
    title: string;
    status: IssueStatus;
    type: IssueType;
    assignedTo: { name: string; subordinateRelations: Array<{ managerUserId: string }> } | null;
  }): Promise<boolean> {
    const reason = candidate.type === IssueType.TASK ? 'TASK_OVERDUE' : 'SLA_2H_EXCEEDED';

    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.issue.updateMany({
        where: { id: candidate.id, status: candidate.status },
        data: { status: IssueStatus.ESCALATED },
      });
      if (count === 0) return null; // someone else changed it first

      // The status-history table requires a human author, so the system action is audited here.
      await tx.auditLog.create({
        data: {
          action: 'ISSUE_ESCALATED',
          entityType: 'ISSUE',
          entityId: candidate.id,
          actorId: null,
          oldValues: { status: candidate.status },
          newValues: { status: IssueStatus.ESCALATED, reason },
        },
      });
      return tx.issue.findUniqueOrThrow({ where: { id: candidate.id }, include: ISSUE_LIST_INCLUDE });
    });
    if (!updated) return false;

    try {
      this.realtimeGateway.emitIssueEvent('issue:updated', presentIssue(updated, this.attachmentUrls));

      const managerIds = [
        ...new Set(candidate.assignedTo?.subordinateRelations.map((r) => r.managerUserId) ?? []),
      ];
      const recipients = managerIds.length > 0 ? managerIds : await this.activeSupervisorIds();

      const noun = candidate.type === IssueType.TASK ? 'Task' : 'Issue';
      const message = candidate.assignedTo
        ? candidate.type === IssueType.TASK
          ? `Task "${candidate.title}" assigned to ${candidate.assignedTo.name} is past its deadline.`
          : `An issue assigned to ${candidate.assignedTo.name} has been unresolved for over 2 hours.`
        : `${noun} "${candidate.title}" has had no assignee for over 2 hours.`;

      for (const recipientId of recipients) {
        await this.notificationsService.createNotification({
          recipientId,
          type: 'ESCALATION',
          title: `${noun} Escalated: ${candidate.title}`,
          message,
          referenceType: 'ISSUE',
          referenceId: candidate.id,
        });
      }
    } catch (err) {
      // The escalation itself is committed; only the alerts failed.
      this.logger.error(`Escalation alerts for ${candidate.id} failed: ${(err as Error).message}`);
    }
    return true;
  }

  private async activeSupervisorIds(): Promise<string[]> {
    const supervisors = await this.prisma.user.findMany({
      where: { OR: [{ roles: { has: Role.SUPERVISOR } }, { roles: { has: Role.ADMIN } }], isActive: true },
      select: { id: true },
    });
    return supervisors.map((s) => s.id);
  }
}
