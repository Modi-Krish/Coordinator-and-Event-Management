import { Injectable, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma, Role } from '@prisma/client';
import type { AuthUser } from './auth-user';
import type { IssueActor } from '../issues/issue-workflow';

/**
 * AuthorizationService
 *
 * Centralized RBAC + designation-aware authorization logic.
 * All rule functions throw ForbiddenException when the caller is not permitted,
 * or return void when the action is allowed — so callers can use them inline.
 *
 * Designation hierarchy (low → high):
 *   STUDENT < COORDINATOR < INTERN ≈ CORE < FACULTY < MANAGER
 *
 * Task assignment matrix:
 *   MANAGER  → anyone in their hierarchy
 *   FACULTY  → INTERN, CORE, COORDINATOR within scope
 *   INTERN   → COORDINATOR within scope
 *   CORE     → COORDINATOR within scope
 *   COORDINATOR → NO ONE
 *   STUDENT  → NO ONE
 */
@Injectable()
export class AuthorizationService {
  constructor(private prisma: PrismaService) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Helper: get the designation(s) of a user (array, lowercased for matching)
  // ─────────────────────────────────────────────────────────────────────────
  private desig(user: any): string[] {
    return (user?.designations ?? []).map((d: string) => d.toUpperCase());
  }

  private hasDesignation(user: any, ...desigs: string[]): boolean {
    const d = this.desig(user);
    return desigs.some((x) => d.includes(x.toUpperCase()));
  }

  private isSupervisorOrAdmin(user: any): boolean {
    return (
      user?.roles?.includes(Role.SUPERVISOR) ||
      user?.roles?.includes(Role.ADMIN)
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Hierarchy: is `targetUserId` a subordinate of `managerId` in the DB?
  // ─────────────────────────────────────────────────────────────────────────
  async isSubordinate(managerId: string, targetUserId: string): Promise<boolean> {
    if (managerId === targetUserId) return false;
    const rel = await this.prisma.userRelationship.findFirst({
      where: { managerUserId: managerId, subordinateUserId: targetUserId },
    });
    return !!rel;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canAssignTask
  // ─────────────────────────────────────────────────────────────────────────
  async canAssignTask(
    assigner: any,
    assigneeId: string,
  ): Promise<void> {
    // Coordinator and Student cannot assign tasks to anyone
    if (
      this.hasDesignation(assigner, 'COORDINATOR', 'STUDENT') &&
      !this.isSupervisorOrAdmin(assigner)
    ) {
      throw new ForbiddenException(
        'Coordinators and Students cannot assign tasks to others.',
      );
    }

    // ADMINs bypass scope checks
    if (assigner?.roles?.includes(Role.ADMIN)) return;

    // Fetch the potential assignee
    const assignee = await this.prisma.user.findUnique({
      where: { id: assigneeId },
      select: { id: true, designations: true, roles: true },
    });

    if (!assignee) {
      throw new ForbiddenException('Assignee not found.');
    }

    const assigneeDesig = (assignee.designations ?? []).map((d) => d.toUpperCase());

    // MANAGER — can assign to anyone in their hierarchy
    if (this.hasDesignation(assigner, 'MANAGER')) {
      const inScope = await this.isSubordinate(assigner.userId, assigneeId);
      // Managers see everyone; for supervisors with manager designation allow broad scope
      if (!inScope && !this.isSupervisorOrAdmin(assigner)) {
        throw new ForbiddenException(
          'Manager can only assign tasks to users within their organizational scope.',
        );
      }
      return; // allowed
    }

    // FACULTY — can assign to INTERN, CORE, COORDINATOR within scope
    if (this.hasDesignation(assigner, 'FACULTY')) {
      const allowedAssigneeDesigs = ['INTERN', 'CORE', 'COORDINATOR'];
      const assigneeOk = allowedAssigneeDesigs.some((d) => assigneeDesig.includes(d));
      if (!assigneeOk) {
        throw new ForbiddenException(
          'Faculty can only assign tasks to Interns, Core Members, or Coordinators.',
        );
      }
      const inScope = await this.isSubordinate(assigner.userId, assigneeId);
      if (!inScope) {
        throw new ForbiddenException(
          'Faculty can only assign tasks to users within their authorized scope.',
        );
      }
      return;
    }

    // INTERN or CORE — can assign to COORDINATOR within scope
    if (this.hasDesignation(assigner, 'INTERN', 'CORE')) {
      const assigneeOk = assigneeDesig.includes('COORDINATOR');
      if (!assigneeOk) {
        throw new ForbiddenException(
          'Interns and Core Members can only assign tasks to Coordinators.',
        );
      }
      const inScope = await this.isSubordinate(assigner.userId, assigneeId);
      if (!inScope) {
        throw new ForbiddenException(
          'You can only assign tasks to Coordinators within your authorized scope.',
        );
      }
      return;
    }

    // SUPERVISOR role (without a specific designation) — treat as MANAGER-level
    if (this.isSupervisorOrAdmin(assigner)) return;

    // Default deny
    throw new ForbiddenException('You are not authorized to assign tasks.');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canViewIssue
  // ─────────────────────────────────────────────────────────────────────────
  async canViewIssue(user: any, issue: any): Promise<boolean> {
    if (!issue) return false;

    // Admin/Supervisor/Manager — full visibility (same rule as getIssueVisibilityFilter)
    if (this.isSupervisorOrAdmin(user) || this.hasDesignation(user, 'MANAGER')) return true;

    // Reporter or direct assignee
    if (issue.reportedById === user.userId) return true;
    if (issue.assignedToId === user.userId) return true;

    // Interns/Core/Faculty: can see issues assigned to their subordinates
    if (this.hasDesignation(user, 'MANAGER', 'FACULTY', 'INTERN', 'CORE')) {
      if (issue.assignedToId) {
        const inScope = await this.isSubordinate(user.userId, issue.assignedToId);
        if (inScope) return true;
      }
    }

    return false;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canAssignIssue (direct assignment by authority)
  // ─────────────────────────────────────────────────────────────────────────
  async canAssignIssue(assigner: any, assigneeId: string): Promise<void> {
    if (assigner?.roles?.includes(Role.ADMIN)) return;

    // Coordinators and Students cannot assign issues
    if (this.hasDesignation(assigner, 'COORDINATOR', 'STUDENT')) {
      throw new ForbiddenException('Coordinators cannot assign issues to others.');
    }

    // Supervisors/Managers can assign broadly
    if (this.isSupervisorOrAdmin(assigner)) return;

    // Faculty/Intern/Core must have scope relationship
    if (this.hasDesignation(assigner, 'MANAGER', 'FACULTY', 'INTERN', 'CORE')) {
      const inScope = await this.isSubordinate(assigner.userId, assigneeId);
      if (!inScope) {
        throw new ForbiddenException(
          'You can only assign issues to users within your authorized scope.',
        );
      }
      return;
    }

    throw new ForbiddenException('You are not authorized to assign issues.');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canUpdateIssue
  // ─────────────────────────────────────────────────────────────────────────
  async canUpdateIssue(user: any, issue: any): Promise<void> {
    const isOwner = issue.reportedById === user.userId;
    const isAssignee = issue.assignedToId === user.userId;
    const isSupervisorOrAdmin = this.isSupervisorOrAdmin(user);

    if (!isOwner && !isAssignee && !isSupervisorOrAdmin) {
      // Interns/Core/Faculty managing subordinate issues
      if (
        this.hasDesignation(user, 'MANAGER', 'FACULTY', 'INTERN', 'CORE') &&
        issue.assignedToId
      ) {
        const inScope = await this.isSubordinate(user.userId, issue.assignedToId);
        if (inScope) return;
      }
      throw new ForbiddenException('Not authorized to update this issue.');
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canViewUserLocation
  // ─────────────────────────────────────────────────────────────────────────
  async canViewUserLocation(viewer: any, targetUserId: string): Promise<boolean> {
    if (this.isSupervisorOrAdmin(viewer)) return true;
    if (this.hasDesignation(viewer, 'MANAGER')) return true;
    if (this.hasDesignation(viewer, 'FACULTY', 'INTERN', 'CORE')) {
      return this.isSubordinate(viewer.userId, targetUserId);
    }
    return false;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canResolveIssue
  // ─────────────────────────────────────────────────────────────────────────
  canResolveIssue(user: any, issue: any): boolean {
    const isAssignee = issue.assignedToId === user.userId;
    const isSupervisorOrAdmin = this.isSupervisorOrAdmin(user);
    return isAssignee || isSupervisorOrAdmin;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // canVerifyIssue — SUPERVISOR or ADMIN only
  // ─────────────────────────────────────────────────────────────────────────
  canVerifyIssue(user: any): boolean {
    return this.isSupervisorOrAdmin(user);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // getIssueVisibilityFilter — THE visibility rule for issues.
  //
  // Used by list, detail, history, attachments, dashboard stats. (The realtime
  // audience in RealtimeGateway.emitIssueEvent mirrors it.) Returns `null`
  // when the user may see every issue, otherwise a Prisma `where` fragment to
  // AND into the query. Reading an issue outside this filter is a 404.
  //
  //   SUPERVISOR / ADMIN / MANAGER designation → everything
  //   FACULTY / INTERN / CORE → own reported + own assigned + direct reports' assigned
  //   other STAFF             → own reported + own assigned
  //   everyone else           → own reported
  // ─────────────────────────────────────────────────────────────────────────
  async getIssueVisibilityFilter(user: AuthUser): Promise<Prisma.IssueWhereInput | null> {
    if (this.isSupervisorOrAdmin(user) || this.hasDesignation(user, 'MANAGER')) {
      return null;
    }

    if (this.hasDesignation(user, 'FACULTY', 'INTERN', 'CORE')) {
      const relations = await this.prisma.userRelationship.findMany({
        where: { managerUserId: user.userId },
        select: { subordinateUserId: true },
      });
      const subordinateIds = relations.map((r) => r.subordinateUserId);
      return {
        OR: [
          { assignedToId: user.userId },
          { reportedById: user.userId },
          ...(subordinateIds.length > 0 ? [{ assignedToId: { in: subordinateIds } }] : []),
        ],
      };
    }

    if (user.roles?.includes(Role.STAFF)) {
      return { OR: [{ assignedToId: user.userId }, { reportedById: user.userId }] };
    }

    return { reportedById: user.userId };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // resolveIssueActors — how is `user` related to this issue?
  // Feeds the status transition table (issues/issue-workflow.ts).
  // ─────────────────────────────────────────────────────────────────────────
  async resolveIssueActors(
    user: AuthUser,
    issue: { reportedById: string; assignedToId: string | null },
  ): Promise<Set<IssueActor>> {
    const actors = new Set<IssueActor>();

    if (this.isSupervisorOrAdmin(user)) actors.add('SUPERVISOR');
    if (issue.reportedById === user.userId) actors.add('REPORTER');
    if (issue.assignedToId && issue.assignedToId === user.userId) actors.add('ASSIGNEE');

    if (
      issue.assignedToId &&
      issue.assignedToId !== user.userId &&
      this.hasDesignation(user, 'MANAGER', 'FACULTY', 'INTERN', 'CORE') &&
      (await this.isSubordinate(user.userId, issue.assignedToId))
    ) {
      actors.add('MANAGER');
    }

    return actors;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Calling policy (default — confirm with product):
  //   SUPERVISOR / ADMIN / MANAGER designation → any active user
  //   FACULTY / INTERN / CORE                  → their direct reports and their own managers
  //   everyone else                            → only their own direct managers
  // ─────────────────────────────────────────────────────────────────────────
  async canInitiateCall(caller: AuthUser, targetUserId: string): Promise<boolean> {
    if (caller.userId === targetUserId) return false;
    if (this.isSupervisorOrAdmin(caller) || this.hasDesignation(caller, 'MANAGER')) return true;
    if (
      this.hasDesignation(caller, 'FACULTY', 'INTERN', 'CORE') &&
      (await this.isSubordinate(caller.userId, targetUserId))
    ) {
      return true;
    }
    // The target is one of the caller's own managers.
    return this.isSubordinate(targetUserId, caller.userId);
  }

  /**
   * The same policy as a query: everybody this user may call, without the user
   * and without deactivated accounts. (Schema naming: `managerRelations` are the
   * rows in which that person is the manager.)
   */
  getCallContactsFilter(caller: AuthUser): Prisma.UserWhereInput {
    const others = { isActive: true, id: { not: caller.userId } };
    if (this.isSupervisorOrAdmin(caller) || this.hasDesignation(caller, 'MANAGER')) return others;

    const myManagers: Prisma.UserWhereInput = {
      managerRelations: { some: { subordinateUserId: caller.userId } },
    };
    if (!this.hasDesignation(caller, 'FACULTY', 'INTERN', 'CORE')) return { ...others, ...myManagers };

    const myReports: Prisma.UserWhereInput = {
      subordinateRelations: { some: { managerUserId: caller.userId } },
    };
    return { ...others, OR: [myManagers, myReports] };
  }

  /** WebRTC signalling is allowed in both directions of an allowed call. */
  async canSignal(
    caller: AuthUser,
    target: { id: string; roles: Role[]; designations: string[] },
  ): Promise<boolean> {
    if (await this.canInitiateCall(caller, target.id)) return true;
    return this.canInitiateCall(
      { userId: target.id, roles: target.roles, designations: target.designations },
      caller.userId,
    );
  }
}
