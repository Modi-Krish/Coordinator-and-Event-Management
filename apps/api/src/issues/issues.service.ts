import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { IssueStatus, IssueType, Priority, Prisma, Role } from '@prisma/client';
import type { AuthUser } from '../auth/auth-user';
import { AuthorizationService } from '../auth/authorization.service';
import { getUploadMaxBytes } from '../common/env';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { AttachmentUrlService } from '../storage/attachment-url.service';
import { STORAGE_SERVICE } from '../storage/storage.interface';
import type { IStorageService } from '../storage/storage.interface';
import { validateUpload } from '../storage/upload-validation';
import type { CreateTaskDto, ReportIssueDto } from './dto/report-issue.dto';
import type {
  AssignIssueDto,
  ListIssuesQueryDto,
  UpdatePriorityDto,
  UpdateStatusDto,
} from './dto/issue-actions.dto';
import { ISSUE_DETAIL_INCLUDE, ISSUE_LIST_INCLUDE, presentIssue } from './issue-presenter';
import {
  ASSIGNABLE_STATUSES,
  TERMINAL_STATUSES,
  assertTransition,
  timestampPatch,
} from './issue-workflow';

// ─── Constants ───────────────────────────────────────────────────────────────
const COORDINATOR_POOL_KEY = 'global';
/** Hard ceiling on list responses until cursor pagination lands. */
const MAX_LIST_ROWS = 500;
const MAX_ATTACHMENTS_PER_ISSUE = 20;
const ASSIGNABLE_ROLES: Role[] = [Role.STAFF, Role.SUPERVISOR, Role.ADMIN];
/** Statuses in which the reporter may still withdraw (delete) their own report. */
const REPORTER_DELETABLE_STATUSES: IssueStatus[] = [
  IssueStatus.REPORTED,
  IssueStatus.RECEIVED,
  IssueStatus.ASSIGNED,
];
const TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

/** The minimum an authorisation / state-machine decision needs about an issue. */
const ISSUE_CORE_SELECT = {
  id: true,
  title: true,
  type: true,
  status: true,
  priority: true,
  reportedById: true,
  assignedToId: true,
  restrictToRole: true,
  startedAt: true,
} satisfies Prisma.IssueSelect;

type IssueCore = Prisma.IssueGetPayload<{ select: typeof ISSUE_CORE_SELECT }>;

@Injectable()
export class IssuesService {
  private readonly logger = new Logger(IssuesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly realtimeGateway: RealtimeGateway,
    private readonly authorizationService: AuthorizationService,
    @Inject(STORAGE_SERVICE) private readonly storageService: IStorageService,
    private readonly attachmentUrls: AttachmentUrlService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Shared helpers
  // ─────────────────────────────────────────────────────────────────────────

  private present<T extends { attachments?: Array<{ fileUrl: string; fileSize: bigint | null }> }>(
    issue: T,
  ) {
    return presentIssue(issue, this.attachmentUrls);
  }

  /** `where` that restricts any issue query to what `user` may see. */
  private async visibleWhere(
    user: AuthUser,
    extra: Prisma.IssueWhereInput = {},
  ): Promise<Prisma.IssueWhereInput> {
    const filter = await this.authorizationService.getIssueVisibilityFilter(user);
    return filter ? { AND: [extra, filter] } : extra;
  }

  /**
   * Loads an issue the user may see, or 404s. "Not visible" and "does not
   * exist" are deliberately indistinguishable so ids cannot be probed.
   */
  private async findVisibleCore(user: AuthUser, issueId: string): Promise<IssueCore> {
    const issue = await this.prisma.issue.findFirst({
      where: await this.visibleWhere(user, { id: issueId }),
      select: ISSUE_CORE_SELECT,
    });
    if (!issue) throw new NotFoundException('Issue not found');
    return issue;
  }

  /** Side effects that must never turn a committed write into an HTTP error. */
  private async afterCommit(label: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.logger.error(`${label} failed after commit: ${(err as Error).message}`);
    }
  }

  private async assertAssignable(userId: string): Promise<void> {
    const assignee = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isActive: true, roles: true },
    });
    if (!assignee) throw new NotFoundException('Assignee not found');
    if (!assignee.isActive) throw new BadRequestException('Assignee account is deactivated');
    if (!assignee.roles.some((role) => ASSIGNABLE_ROLES.includes(role))) {
      throw new BadRequestException('Issues can only be assigned to staff members');
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Round-robin: next active COORDINATOR after the persisted cursor.
  //
  // Must run inside the transaction that creates the issue. A transaction-level
  // advisory lock serialises concurrent reports (READ COMMITTED alone does not),
  // and the cursor only advances if the issue insert commits with it. The pick
  // is "first id greater than the last assignee, wrapping" so a deactivated
  // last assignee does not restart the rotation.
  // ─────────────────────────────────────────────────────────────────────────
  private async pickNextCoordinator(tx: Prisma.TransactionClient): Promise<string | null> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${COORDINATOR_POOL_KEY}))`;

    const coordinators = await tx.user.findMany({
      where: {
        roles: { has: Role.STAFF },
        designations: { has: 'COORDINATOR' },
        isActive: true,
      },
      select: { id: true },
    });
    if (coordinators.length === 0) return null;

    const ids = coordinators.map((c) => c.id).sort();
    const cursor = await tx.roundRobinCursor.findUnique({
      where: { poolKey: COORDINATOR_POOL_KEY },
    });
    const last = cursor?.lastAssigneeId ?? null;
    const next = (last ? ids.find((id) => id > last) : undefined) ?? ids[0];

    await tx.roundRobinCursor.upsert({
      where: { poolKey: COORDINATOR_POOL_KEY },
      update: { lastAssigneeId: next },
      create: { poolKey: COORDINATOR_POOL_KEY, lastAssigneeId: next },
    });
    return next;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // reportIssue / createTask
  //
  // Mechanism A: citizen/student reports an ISSUE → auto round-robin.
  // Mechanism B: an authorised user supplies assignedToId → direct assignment.
  // ─────────────────────────────────────────────────────────────────────────
  async reportIssue(user: AuthUser, dto: ReportIssueDto) {
    return this.createRecord(user, dto, IssueType.ISSUE);
  }

  async createTask(user: AuthUser, dto: CreateTaskDto) {
    const designations = (user.designations ?? []).map((d) => d.toUpperCase());
    if (
      (designations.includes('COORDINATOR') ||
        designations.includes('STUDENT') ||
        user.roles?.includes(Role.CITIZEN)) &&
      dto.assignedToId
    ) {
      throw new ForbiddenException('Coordinators cannot assign tasks to others.');
    }
    return this.createRecord(user, dto, IssueType.TASK);
  }

  private async createRecord(
    user: AuthUser,
    dto: ReportIssueDto & Partial<Pick<CreateTaskDto, 'restrictToRole'>>,
    type: IssueType,
  ) {
    let assigneeId: string | null = dto.assignedToId ?? null;
    let assignmentMethod: 'DIRECT' | 'ROUND_ROBIN' | null = null;

    if (assigneeId) {
      if (type === IssueType.TASK) {
        await this.authorizationService.canAssignTask(user, assigneeId);
      } else {
        await this.authorizationService.canAssignIssue(user, assigneeId);
      }
      await this.assertAssignable(assigneeId);
      assignmentMethod = 'DIRECT';
    }

    const issue = await this.prisma.$transaction(async (tx) => {
      if (!assigneeId && type === IssueType.ISSUE) {
        assigneeId = await this.pickNextCoordinator(tx);
        if (assigneeId) assignmentMethod = 'ROUND_ROBIN';
      }

      const status = assigneeId ? IssueStatus.ASSIGNED : IssueStatus.REPORTED;

      const created = await tx.issue.create({
        data: {
          title: dto.title,
          description: dto.description,
          category: dto.category,
          priority: dto.priority ?? Priority.MEDIUM,
          locationLat: dto.locationLat,
          locationLng: dto.locationLng,
          address: dto.address,
          deadline: dto.deadline ? new Date(dto.deadline) : undefined,
          reportedById: user.userId,
          assignedToId: assigneeId,
          status,
          type,
          // Only tasks can be locked to a role level; a citizen report never is.
          restrictToRole: type === IssueType.TASK ? (dto.restrictToRole ?? null) : null,
        },
        include: ISSUE_LIST_INCLUDE,
      });

      await tx.issueStatusHistory.create({
        data: {
          issueId: created.id,
          changedById: user.userId,
          oldStatus: null,
          newStatus: status,
          remarks: assigneeId
            ? `Issue created and ${assignmentMethod === 'ROUND_ROBIN' ? 'auto-' : ''}assigned.`
            : 'Issue reported, awaiting assignment.',
          newAssigneeId: assigneeId,
          assignmentMethod,
        },
      });

      await tx.auditLog.create({
        data: {
          action: 'ISSUE_CREATED',
          entityType: 'ISSUE',
          entityId: created.id,
          actorId: user.userId,
          newValues: { assigneeId, assignmentMethod, status, type },
        },
      });

      return created;
    }, TX_OPTIONS);

    const presented = this.present(issue);

    await this.afterCommit('Issue creation notifications', async () => {
      if (issue.assignedToId) {
        await this.notificationsService.createNotification({
          recipientId: issue.assignedToId,
          type: 'ISSUE_ASSIGNED',
          title: type === IssueType.TASK ? 'New Task Assigned' : 'New Issue Assigned',
          message: `A new ${type === IssueType.TASK ? 'task' : 'issue'} "${issue.title}" has been assigned to you.`,
          referenceType: 'ISSUE',
          referenceId: issue.id,
        });
      } else {
        await this.notifySupervisorsOfUnassigned(issue.id, issue.title, type);
      }
    });
    await this.afterCommit('Issue creation broadcast', async () =>
      this.realtimeGateway.emitIssueEvent('issue:new', presented),
    );

    return presented;
  }

  private async notifySupervisorsOfUnassigned(issueId: string, title: string, type: IssueType) {
    const supervisors = await this.prisma.user.findMany({
      where: { OR: [{ roles: { has: Role.SUPERVISOR } }, { roles: { has: Role.ADMIN } }], isActive: true },
      select: { id: true },
    });
    const message =
      type === IssueType.TASK
        ? `Task "${title}" has no assignee. Manual assignment required.`
        : `Issue "${title}" has no eligible coordinator. Manual assignment required.`;
    for (const supervisor of supervisors) {
      await this.notificationsService.createNotification({
        recipientId: supervisor.id,
        type: 'ISSUE_UNASSIGNED',
        title: type === IssueType.TASK ? 'Task Needs Assignment' : 'Issue Needs Assignment',
        message,
        referenceType: 'ISSUE',
        referenceId: issueId,
      });
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Direct / manual assignment (PATCH /issues/:id/assign)
  // ─────────────────────────────────────────────────────────────────────────
  async assignIssue(user: AuthUser, issueId: string, dto: AssignIssueDto) {
    const issue = await this.findVisibleCore(user, issueId);

    if (!ASSIGNABLE_STATUSES.includes(issue.status)) {
      throw new ConflictException(`Cannot assign an issue that is ${issue.status}`);
    }
    if (issue.assignedToId === dto.assigneeId && issue.status === IssueStatus.ASSIGNED) {
      throw new ConflictException('Issue is already assigned to this user');
    }

    if (issue.type === IssueType.TASK) {
      await this.authorizationService.canAssignTask(user, dto.assigneeId);
    } else {
      await this.authorizationService.canAssignIssue(user, dto.assigneeId);
    }
    await this.assertAssignable(dto.assigneeId);

    const previousAssigneeId = issue.assignedToId;

    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.issue.updateMany({
        where: { id: issueId, status: issue.status },
        data: { assignedToId: dto.assigneeId, status: IssueStatus.ASSIGNED },
      });
      if (count === 0) {
        throw new ConflictException('The issue was changed by someone else; reload and try again');
      }

      await tx.issueStatusHistory.create({
        data: {
          issueId,
          changedById: user.userId,
          oldStatus: issue.status,
          newStatus: IssueStatus.ASSIGNED,
          remarks: dto.remarks ?? 'Manually assigned by authorized supervisor.',
          previousAssigneeId,
          newAssigneeId: dto.assigneeId,
          assignmentMethod: 'MANUAL_REASSIGN',
        },
      });
      await tx.auditLog.create({
        data: {
          action: 'ISSUE_ASSIGNED',
          entityType: 'ISSUE',
          entityId: issueId,
          actorId: user.userId,
          oldValues: { assigneeId: previousAssigneeId, status: issue.status },
          newValues: { assigneeId: dto.assigneeId, assignmentMethod: 'MANUAL_REASSIGN' },
        },
      });

      return tx.issue.findUniqueOrThrow({ where: { id: issueId }, include: ISSUE_LIST_INCLUDE });
    }, TX_OPTIONS);

    const presented = this.present(updated);

    await this.afterCommit('Assignment notifications', async () => {
      await this.notificationsService.createNotification({
        recipientId: dto.assigneeId,
        type: 'ISSUE_ASSIGNED',
        title: 'Issue Directly Assigned to You',
        message: `Issue "${updated.title}" has been directly assigned to you by a supervisor.`,
        referenceType: 'ISSUE',
        referenceId: issueId,
      });
      if (previousAssigneeId && previousAssigneeId !== dto.assigneeId) {
        await this.notificationsService.createNotification({
          recipientId: previousAssigneeId,
          type: 'ISSUE_REASSIGNED',
          title: 'Issue Reassigned',
          message: `Issue "${updated.title}" has been reassigned away from you.`,
          referenceType: 'ISSUE',
          referenceId: issueId,
        });
      }
    });
    await this.afterCommit('Assignment broadcast', async () => {
      this.realtimeGateway.emitIssueEvent('issue:updated', presented);
      if (previousAssigneeId && previousAssigneeId !== dto.assigneeId) {
        this.realtimeGateway.emitIssueWithdrawn(presented, previousAssigneeId);
      }
    });

    return presented;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Reads — every read goes through the single visibility rule
  // ─────────────────────────────────────────────────────────────────────────
  async getIssues(user: AuthUser, query: ListIssuesQueryDto = {}) {
    const where = await this.visibleWhere(user, query.type ? { type: query.type } : {});
    const issues = await this.prisma.issue.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: MAX_LIST_ROWS,
      include: ISSUE_LIST_INCLUDE,
    });
    return issues.map((issue) => this.present(issue));
  }

  async getIssueById(user: AuthUser, issueId: string) {
    const issue = await this.prisma.issue.findFirst({
      where: await this.visibleWhere(user, { id: issueId }),
      include: ISSUE_DETAIL_INCLUDE,
    });
    if (!issue) throw new NotFoundException('Issue not found');
    return this.present(issue);
  }

  async getIssueHistory(user: AuthUser, issueId: string) {
    await this.findVisibleCore(user, issueId);
    return this.prisma.issueStatusHistory.findMany({
      where: { issueId },
      orderBy: { createdAt: 'asc' },
      include: { changedBy: { select: { id: true, name: true } } },
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // updateIssueStatus — gated by the transition table (issue-workflow.ts)
  // ─────────────────────────────────────────────────────────────────────────
  async updateIssueStatus(user: AuthUser, issueId: string, dto: UpdateStatusDto) {
    const issue = await this.findVisibleCore(user, issueId);

    const actors = await this.authorizationService.resolveIssueActors(user, issue);
    if (actors.size === 0) {
      throw new ForbiddenException('Not authorized to update this issue.');
    }

    // BR-ISSUE-04: role-restricted tasks
    if (
      issue.restrictToRole &&
      !user.roles?.includes(issue.restrictToRole) &&
      !user.roles?.includes(Role.ADMIN)
    ) {
      throw new ForbiddenException(`This task is restricted to ${issue.restrictToRole} level`);
    }

    // BR-ISSUE-02: verification gate (checked first so the message is specific)
    if (dto.status === IssueStatus.VERIFIED && !this.authorizationService.canVerifyIssue(user)) {
      throw new ForbiddenException('Only supervisors or admins can verify issues');
    }

    assertTransition(issue.status, dto.status, actors);

    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional on the status we validated against: two concurrent
      // updates cannot both succeed from the same starting state.
      const { count } = await tx.issue.updateMany({
        where: { id: issueId, status: issue.status },
        data: { status: dto.status, ...timestampPatch(issue.status, dto.status, issue.startedAt) },
      });
      if (count === 0) {
        throw new ConflictException('The issue was changed by someone else; reload and try again');
      }

      await tx.issueStatusHistory.create({
        data: {
          issueId,
          changedById: user.userId,
          oldStatus: issue.status,
          newStatus: dto.status,
          remarks: dto.remarks,
        },
      });
      await tx.auditLog.create({
        data: {
          action: 'STATUS_CHANGED',
          entityType: 'ISSUE',
          entityId: issueId,
          actorId: user.userId,
          oldValues: { status: issue.status },
          newValues: { status: dto.status },
        },
      });

      return tx.issue.findUniqueOrThrow({ where: { id: issueId }, include: ISSUE_LIST_INCLUDE });
    }, TX_OPTIONS);

    const presented = this.present(updated);

    await this.afterCommit('Status notifications', async () =>
      this.sendStatusChangeNotifications(updated, user.userId, dto.status),
    );
    await this.afterCommit('Status broadcast', async () =>
      this.realtimeGateway.emitIssueEvent('issue:updated', presented),
    );

    return presented;
  }

  private async sendStatusChangeNotifications(
    issue: { id: string; title: string; reportedById: string; assignedToId: string | null },
    actorId: string,
    newStatus: IssueStatus,
  ) {
    const recipientIds = new Set<string>();
    if (issue.reportedById !== actorId) recipientIds.add(issue.reportedById);
    if (issue.assignedToId && issue.assignedToId !== actorId) recipientIds.add(issue.assignedToId);

    const types: Partial<Record<IssueStatus, string>> = {
      [IssueStatus.ACCEPTED]: 'ISSUE_ACCEPTED',
      [IssueStatus.RESOLVED]: 'ISSUE_RESOLVED',
      [IssueStatus.ESCALATED]: 'ISSUE_ESCALATED',
      [IssueStatus.VERIFIED]: 'ISSUE_VERIFIED',
    };
    const titles: Partial<Record<IssueStatus, string>> = {
      [IssueStatus.ACCEPTED]: 'Issue Accepted',
      [IssueStatus.RESOLVED]: 'Issue Resolved',
      [IssueStatus.ESCALATED]: 'Issue Escalated',
      [IssueStatus.VERIFIED]: 'Issue Verified',
    };

    for (const recipientId of recipientIds) {
      await this.notificationsService.createNotification({
        recipientId,
        type: types[newStatus] ?? 'ISSUE_UPDATED',
        title: titles[newStatus] ?? 'Issue Status Updated',
        message: `Issue "${issue.title}" status changed to ${newStatus}.`,
        referenceType: 'ISSUE',
        referenceId: issue.id,
      });
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // updateIssuePriority — supervisors, the assignee, or the assignee's manager
  // ─────────────────────────────────────────────────────────────────────────
  async updateIssuePriority(user: AuthUser, issueId: string, dto: UpdatePriorityDto) {
    const issue = await this.findVisibleCore(user, issueId);

    const actors = await this.authorizationService.resolveIssueActors(user, issue);
    if (!actors.has('SUPERVISOR') && !actors.has('ASSIGNEE') && !actors.has('MANAGER')) {
      throw new ForbiddenException('Not authorized to change this issue\'s priority');
    }
    if (TERMINAL_STATUSES.includes(issue.status)) {
      throw new ConflictException(`Cannot change the priority of an issue that is ${issue.status}`);
    }

    if (issue.priority !== dto.priority) {
      await this.prisma.$transaction(async (tx) => {
        await tx.issue.update({ where: { id: issueId }, data: { priority: dto.priority } });
        await tx.auditLog.create({
          data: {
            action: 'PRIORITY_CHANGED',
            entityType: 'ISSUE',
            entityId: issueId,
            actorId: user.userId,
            oldValues: { priority: issue.priority },
            newValues: { priority: dto.priority },
          },
        });
      }, TX_OPTIONS);
    }

    const updated = await this.prisma.issue.findUniqueOrThrow({
      where: { id: issueId },
      include: ISSUE_LIST_INCLUDE,
    });
    const presented = this.present(updated);
    if (issue.priority !== dto.priority) {
      await this.afterCommit('Priority broadcast', async () =>
        this.realtimeGateway.emitIssueEvent('issue:updated', presented),
      );
    }
    return presented;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // uploadAttachment — participants only; content-validated; never trusts
  // the client's file name or MIME type
  // ─────────────────────────────────────────────────────────────────────────
  async uploadAttachment(user: AuthUser, issueId: string, file: Express.Multer.File | undefined) {
    const issue = await this.findVisibleCore(user, issueId);

    const actors = await this.authorizationService.resolveIssueActors(user, issue);
    if (!actors.has('REPORTER') && !actors.has('ASSIGNEE') && !actors.has('SUPERVISOR')) {
      throw new ForbiddenException('Not authorized to upload attachments for this issue');
    }
    if (TERMINAL_STATUSES.includes(issue.status)) {
      throw new ConflictException(`Cannot add attachments to an issue that is ${issue.status}`);
    }

    const detected = validateUpload(file, getUploadMaxBytes());
    const upload = file as Express.Multer.File; // validateUpload throws when it is missing

    const existing = await this.prisma.issueAttachment.count({ where: { issueId } });
    if (existing >= MAX_ATTACHMENTS_PER_ISSUE) {
      throw new ConflictException(`An issue can have at most ${MAX_ATTACHMENTS_PER_ISSUE} attachments`);
    }

    const stored = { ...upload, mimetype: detected.mime, originalname: `upload.${detected.ext}` };
    const fileUrl = await this.storageService.uploadFile(stored, `issues/${issueId}`);

    let attachment;
    try {
      attachment = await this.prisma.issueAttachment.create({
        data: {
          issueId,
          uploadedById: user.userId,
          fileUrl,
          fileType: detected.ext,
          mimeType: detected.mime,
          fileSize: upload.size,
        },
        include: { uploadedBy: { select: { id: true, name: true, designations: true } } },
      });
    } catch (err) {
      // Do not leave an orphaned file behind when the row could not be written.
      await this.storageService
        .deleteFile(fileUrl)
        .catch((e: Error) => this.logger.warn(`Orphan cleanup failed: ${e.message}`));
      throw err;
    }

    await this.afterCommit('Attachment broadcast', async () => {
      const updated = await this.prisma.issue.findUniqueOrThrow({
        where: { id: issueId },
        include: ISSUE_LIST_INCLUDE,
      });
      this.realtimeGateway.emitIssueEvent('issue:updated', this.present(updated));
    });

    return {
      ...attachment,
      fileUrl: this.attachmentUrls.sign(attachment.fileUrl),
      fileSize: attachment.fileSize == null ? null : Number(attachment.fileSize),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // deleteIssue
  //   reporter   — only while the report is still untouched (REPORTED/ASSIGNED)
  //   supervisor — any issue that has not been VERIFIED/CLOSED
  //   admin      — anything (completed work is evidence; only admins remove it)
  // The deletion is audited with a snapshot of what was removed.
  // ─────────────────────────────────────────────────────────────────────────
  async deleteIssue(user: AuthUser, issueId: string) {
    const issue = await this.findVisibleCore(user, issueId);

    const actors = await this.authorizationService.resolveIssueActors(user, issue);
    const isAdmin = !!user.roles?.includes(Role.ADMIN);
    const completed = issue.status === IssueStatus.VERIFIED || issue.status === IssueStatus.CLOSED;

    const allowed = isAdmin
      ? true
      : actors.has('SUPERVISOR')
        ? !completed
        : actors.has('REPORTER') && REPORTER_DELETABLE_STATUSES.includes(issue.status);
    if (!allowed) {
      throw new ForbiddenException(
        actors.has('REPORTER') || actors.has('SUPERVISOR')
          ? `This issue can no longer be deleted (status ${issue.status})`
          : 'Not authorized to delete this issue',
      );
    }

    const attachments = await this.prisma.issueAttachment.findMany({
      where: { issueId },
      select: { fileUrl: true },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.issueAttachment.deleteMany({ where: { issueId } });
      await tx.notification.deleteMany({ where: { referenceId: issueId, referenceType: 'ISSUE' } });
      await tx.issueStatusHistory.deleteMany({ where: { issueId } });
      await tx.issue.delete({ where: { id: issueId } });
      await tx.auditLog.create({
        data: {
          action: 'ISSUE_DELETED',
          entityType: 'ISSUE',
          entityId: issueId,
          actorId: user.userId,
          oldValues: {
            title: issue.title,
            type: issue.type,
            status: issue.status,
            reportedById: issue.reportedById,
            assignedToId: issue.assignedToId,
            attachmentCount: attachments.length,
          },
        },
      });
    }, TX_OPTIONS);

    await this.afterCommit('Attachment file cleanup', async () => {
      for (const { fileUrl } of attachments) {
        await this.storageService.deleteFile(fileUrl);
      }
    });
    await this.afterCommit('Delete broadcast', async () =>
      this.realtimeGateway.emitIssueDeleted(issue),
    );

    return { success: true };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // getDashboardStats — scoped by the same visibility rule as the lists
  // ─────────────────────────────────────────────────────────────────────────
  async getDashboardStats(user: AuthUser) {
    const filter = await this.authorizationService.getIssueVisibilityFilter(user);
    const scope = (extra: Prisma.IssueWhereInput): Prisma.IssueWhereInput =>
      filter ? { AND: [extra, filter] } : extra;

    const issueWhere = scope({ type: IssueType.ISSUE });
    const taskWhere = scope({ type: IssueType.TASK });

    const openStatuses = [
      IssueStatus.REPORTED,
      IssueStatus.RECEIVED,
      IssueStatus.ASSIGNED,
      IssueStatus.ACCEPTED,
      IssueStatus.IN_PROGRESS,
      IssueStatus.ESCALATED,
    ];
    const completedStatuses = [IssueStatus.RESOLVED, IssueStatus.VERIFIED, IssueStatus.CLOSED];

    const [
      totalIssues,
      openIssues,
      inProgressIssues,
      resolvedIssues,
      escalatedIssues,
      criticalIssues,
      unassignedIssues,
      totalTasks,
      pendingTasks,
      inProgressTasks,
      completedTasks,
      overdueTasks,
    ] = await Promise.all([
      this.prisma.issue.count({ where: issueWhere }),
      this.prisma.issue.count({ where: { ...issueWhere, status: { in: openStatuses } } }),
      this.prisma.issue.count({
        where: { ...issueWhere, status: { in: [IssueStatus.ACCEPTED, IssueStatus.IN_PROGRESS] } },
      }),
      this.prisma.issue.count({ where: { ...issueWhere, status: { in: completedStatuses } } }),
      this.prisma.issue.count({ where: { ...issueWhere, status: IssueStatus.ESCALATED } }),
      this.prisma.issue.count({
        where: { ...issueWhere, priority: Priority.CRITICAL, status: { in: openStatuses } },
      }),
      this.prisma.issue.count({
        where: { ...issueWhere, assignedToId: null, status: { in: openStatuses } },
      }),
      this.prisma.issue.count({ where: taskWhere }),
      this.prisma.issue.count({
        where: {
          ...taskWhere,
          status: { in: [IssueStatus.REPORTED, IssueStatus.RECEIVED, IssueStatus.ASSIGNED] },
        },
      }),
      this.prisma.issue.count({
        where: { ...taskWhere, status: { in: [IssueStatus.ACCEPTED, IssueStatus.IN_PROGRESS] } },
      }),
      this.prisma.issue.count({ where: { ...taskWhere, status: { in: completedStatuses } } }),
      this.prisma.issue.count({
        where: {
          ...taskWhere,
          deadline: { lt: new Date() },
          status: { in: openStatuses },
        },
      }),
    ]);

    return {
      issues: {
        total: totalIssues,
        open: openIssues,
        inProgress: inProgressIssues,
        resolved: resolvedIssues,
        escalated: escalatedIssues,
        critical: criticalIssues,
        unassigned: unassignedIssues,
      },
      tasks: {
        total: totalTasks,
        pending: pendingTasks,
        inProgress: inProgressTasks,
        completed: completedTasks,
        overdue: overdueTasks,
      },
    };
  }
}
