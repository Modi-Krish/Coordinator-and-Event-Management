import { ConflictException, ForbiddenException } from '@nestjs/common';
import { IssueStatus, type Prisma } from '@prisma/client';

/**
 * Issue lifecycle — the single source of truth for which status changes are
 * legal and who may perform them.
 *
 *   REPORTED ─assign─▶ ASSIGNED ▶ ACCEPTED ▶ IN_PROGRESS ▶ RESOLVED ▶ VERIFIED ▶ CLOSED
 *                                    ▲            │  ▲          │
 *                                    └─ ESCALATED ◀┘  └─ reopen ─┘
 *   any open status ▶ REJECTED (supervisor)        CLOSED / REJECTED are terminal
 *
 * Assignment (REPORTED → ASSIGNED, reassignment) is a separate action
 * (`PATCH /issues/:id/assign`) because it needs an assignee; it is not a plain
 * status change.
 *
 * Actors are *relationships to this issue*, not roles:
 *  - SUPERVISOR: user has the SUPERVISOR or ADMIN role
 *  - ASSIGNEE:   the user the issue is assigned to
 *  - MANAGER:    a manager (FACULTY / INTERN / CORE / MANAGER designation)
 *                of the assignee in the hierarchy
 *  - REPORTER:   the user who reported the issue
 */
export type IssueActor = 'SUPERVISOR' | 'ASSIGNEE' | 'MANAGER' | 'REPORTER';

type Edges = Partial<Record<IssueStatus, readonly IssueActor[]>>;

const S = IssueStatus;

export const TRANSITIONS: Partial<Record<IssueStatus, Edges>> = {
  [S.REPORTED]: { [S.REJECTED]: ['SUPERVISOR'] },
  [S.RECEIVED]: { [S.REJECTED]: ['SUPERVISOR'] },
  [S.ASSIGNED]: {
    [S.ACCEPTED]: ['ASSIGNEE', 'SUPERVISOR'],
    [S.IN_PROGRESS]: ['ASSIGNEE', 'SUPERVISOR'],
    [S.ESCALATED]: ['MANAGER', 'SUPERVISOR'],
    [S.REJECTED]: ['SUPERVISOR'],
  },
  [S.ACCEPTED]: {
    [S.IN_PROGRESS]: ['ASSIGNEE', 'SUPERVISOR'],
    [S.RESOLVED]: ['ASSIGNEE', 'SUPERVISOR'],
    [S.ESCALATED]: ['MANAGER', 'SUPERVISOR'],
    [S.REJECTED]: ['SUPERVISOR'],
  },
  [S.IN_PROGRESS]: {
    [S.RESOLVED]: ['ASSIGNEE', 'SUPERVISOR'],
    [S.ESCALATED]: ['MANAGER', 'SUPERVISOR'],
    [S.REJECTED]: ['SUPERVISOR'],
  },
  [S.ESCALATED]: {
    [S.IN_PROGRESS]: ['ASSIGNEE', 'MANAGER', 'SUPERVISOR'],
    [S.RESOLVED]: ['ASSIGNEE', 'MANAGER', 'SUPERVISOR'],
    [S.REJECTED]: ['SUPERVISOR'],
  },
  [S.RESOLVED]: {
    [S.VERIFIED]: ['SUPERVISOR'],
    [S.CLOSED]: ['SUPERVISOR'],
    [S.IN_PROGRESS]: ['REPORTER', 'ASSIGNEE', 'SUPERVISOR'], // reopen
  },
  [S.VERIFIED]: {
    [S.CLOSED]: ['SUPERVISOR'],
    [S.IN_PROGRESS]: ['SUPERVISOR'], // verification overturned
  },
  // CLOSED and REJECTED are terminal: no outgoing edges.
};

/** Statuses from which nothing may change any more. */
export const TERMINAL_STATUSES: readonly IssueStatus[] = [S.CLOSED, S.REJECTED];

/** Statuses in which an issue can still be (re)assigned. */
export const ASSIGNABLE_STATUSES: readonly IssueStatus[] = [
  S.REPORTED,
  S.RECEIVED,
  S.ASSIGNED,
  S.ACCEPTED,
  S.IN_PROGRESS,
  S.ESCALATED,
];

/**
 * Throws unless `actors` may move an issue from `from` to `to`.
 *  - 409 when no such edge exists for anyone (illegal / no-op transition)
 *  - 403 when the edge exists but none of the caller's relationships allow it
 */
export function assertTransition(
  from: IssueStatus,
  to: IssueStatus,
  actors: ReadonlySet<IssueActor>,
): void {
  if (from === to) {
    throw new ConflictException(`Issue is already ${from}`);
  }
  const allowed = TRANSITIONS[from]?.[to];
  if (!allowed) {
    throw new ConflictException(`Cannot change an issue from ${from} to ${to}`);
  }
  if (!allowed.some((actor) => actors.has(actor))) {
    throw new ForbiddenException(`You are not allowed to change an issue from ${from} to ${to}`);
  }
}

/** Status targets reachable by `actors` from `from` (for UIs and tests). */
export function allowedTargets(
  from: IssueStatus,
  actors: ReadonlySet<IssueActor>,
): IssueStatus[] {
  const edges = TRANSITIONS[from] ?? {};
  return (Object.entries(edges) as Array<[IssueStatus, readonly IssueActor[]]>)
    .filter(([, allowed]) => allowed.some((actor) => actors.has(actor)))
    .map(([to]) => to);
}

/**
 * Milestone timestamps maintained by BR-ISSUE-05, incl. clearing them on reopen.
 *
 * `startedAt` is the issue's current value. Starting from ASSIGNED/ACCEPTED
 * always stamps it (a reassignment restarts the clock); resuming after an
 * escalation or a reopen keeps the original start — unless work never started,
 * e.g. because the SLA job escalated the issue while it was still waiting.
 */
export function timestampPatch(
  from: IssueStatus,
  to: IssueStatus,
  startedAt: Date | null,
  now: Date = new Date(),
): Prisma.IssueUpdateManyMutationInput {
  switch (to) {
    case S.ACCEPTED:
      return { acceptedAt: now };
    case S.IN_PROGRESS: {
      const freshStart = from === S.ASSIGNED || from === S.ACCEPTED;
      const reopened = from === S.RESOLVED || from === S.VERIFIED;
      return {
        ...(reopened ? { resolvedAt: null, verifiedAt: null } : {}),
        ...(freshStart || !startedAt ? { startedAt: now } : {}),
      };
    }
    case S.RESOLVED:
      return { resolvedAt: now };
    case S.VERIFIED:
      return { verifiedAt: now };
    case S.CLOSED:
      return { closedAt: now };
    default:
      return {};
  }
}
