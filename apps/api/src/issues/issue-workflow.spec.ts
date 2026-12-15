import { describe, it, expect } from 'vitest';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { IssueStatus } from '@prisma/client';
import {
  ASSIGNABLE_STATUSES,
  TERMINAL_STATUSES,
  TRANSITIONS,
  allowedTargets,
  assertTransition,
  timestampPatch,
  type IssueActor,
} from './issue-workflow';

const actors = (...list: IssueActor[]) => new Set<IssueActor>(list);
const S = IssueStatus;

describe('issue workflow', () => {
  describe('the happy path', () => {
    it.each([
      [S.ASSIGNED, S.ACCEPTED, 'ASSIGNEE'],
      [S.ASSIGNED, S.IN_PROGRESS, 'ASSIGNEE'],
      [S.ACCEPTED, S.IN_PROGRESS, 'ASSIGNEE'],
      [S.IN_PROGRESS, S.RESOLVED, 'ASSIGNEE'],
      [S.RESOLVED, S.VERIFIED, 'SUPERVISOR'],
      [S.VERIFIED, S.CLOSED, 'SUPERVISOR'],
    ] as const)('%s → %s is allowed for %s', (from, to, actor) => {
      expect(() => assertTransition(from, to, actors(actor))).not.toThrow();
    });
  });

  describe('BR-ISSUE-02: only supervisors/admins verify or close', () => {
    it.each([
      ['ASSIGNEE', S.RESOLVED, S.VERIFIED],
      ['MANAGER', S.RESOLVED, S.VERIFIED],
      ['REPORTER', S.RESOLVED, S.VERIFIED],
      ['ASSIGNEE', S.RESOLVED, S.CLOSED],
      ['REPORTER', S.RESOLVED, S.CLOSED],
      ['ASSIGNEE', S.VERIFIED, S.CLOSED],
    ] as const)('%s cannot go %s → %s (403)', (actor, from, to) => {
      expect(() => assertTransition(from, to, actors(actor))).toThrow(ForbiddenException);
    });

    it('nobody reaches CLOSED without passing through RESOLVED/VERIFIED', () => {
      for (const from of [S.REPORTED, S.ASSIGNED, S.ACCEPTED, S.IN_PROGRESS, S.ESCALATED]) {
        expect(() => assertTransition(from, S.CLOSED, actors('SUPERVISOR'))).toThrow(ConflictException);
        expect(() => assertTransition(from, S.VERIFIED, actors('SUPERVISOR'))).toThrow(ConflictException);
      }
    });
  });

  describe('the reporter has almost no say', () => {
    it('can reopen a RESOLVED issue', () => {
      expect(() => assertTransition(S.RESOLVED, S.IN_PROGRESS, actors('REPORTER'))).not.toThrow();
    });

    it.each([S.ACCEPTED, S.IN_PROGRESS, S.RESOLVED, S.ESCALATED, S.CLOSED, S.REJECTED])(
      'cannot move an ASSIGNED issue to %s',
      (to) => {
        expect(() => assertTransition(S.ASSIGNED, to, actors('REPORTER'))).toThrow();
      },
    );
  });

  describe('escalation and rejection', () => {
    it('lets a manager (not the assignee) escalate open work', () => {
      for (const from of [S.ASSIGNED, S.ACCEPTED, S.IN_PROGRESS]) {
        expect(() => assertTransition(from, S.ESCALATED, actors('MANAGER'))).not.toThrow();
        expect(() => assertTransition(from, S.ESCALATED, actors('ASSIGNEE'))).toThrow(ForbiddenException);
      }
    });

    it('lets the assignee pick escalated work back up', () => {
      expect(() => assertTransition(S.ESCALATED, S.IN_PROGRESS, actors('ASSIGNEE'))).not.toThrow();
      expect(() => assertTransition(S.ESCALATED, S.RESOLVED, actors('MANAGER'))).not.toThrow();
    });

    it('lets only supervisors reject, from any open status', () => {
      for (const from of [S.REPORTED, S.RECEIVED, S.ASSIGNED, S.ACCEPTED, S.IN_PROGRESS, S.ESCALATED]) {
        expect(() => assertTransition(from, S.REJECTED, actors('SUPERVISOR'))).not.toThrow();
        expect(() => assertTransition(from, S.REJECTED, actors('ASSIGNEE', 'REPORTER', 'MANAGER'))).toThrow(
          ForbiddenException,
        );
      }
    });
  });

  describe('terminal states', () => {
    it.each(TERMINAL_STATUSES)('%s has no outgoing edges, even for a supervisor who is also everything else', (from) => {
      const everyone = actors('SUPERVISOR', 'ASSIGNEE', 'MANAGER', 'REPORTER');
      for (const to of Object.values(S)) {
        if (to === from) continue;
        expect(() => assertTransition(from, to, everyone)).toThrow(ConflictException);
      }
      expect(allowedTargets(from, everyone)).toEqual([]);
    });
  });

  describe('409 vs 403', () => {
    it('answers 409 for a no-op change', () => {
      expect(() => assertTransition(S.ASSIGNED, S.ASSIGNED, actors('SUPERVISOR'))).toThrow(ConflictException);
    });

    it('answers 409 (not 403) when the edge does not exist for anyone', () => {
      expect(() => assertTransition(S.REPORTED, S.RESOLVED, actors('SUPERVISOR'))).toThrow(ConflictException);
    });

    it('answers 403 when the edge exists but the caller has no qualifying relationship', () => {
      expect(() => assertTransition(S.ASSIGNED, S.ACCEPTED, actors())).toThrow(ForbiddenException);
    });

    it('never throws for an illegal edge before checking the edge exists (no information leak by role)', () => {
      // A reporter probing an impossible edge learns "no such transition", not "not you".
      expect(() => assertTransition(S.REPORTED, S.VERIFIED, actors('REPORTER'))).toThrow(ConflictException);
    });
  });

  describe('table integrity', () => {
    it('every edge target is a real status, and every edge names at least one actor', () => {
      const known = new Set(Object.values(S));
      for (const [from, edges] of Object.entries(TRANSITIONS)) {
        expect(known.has(from as IssueStatus)).toBe(true);
        for (const [to, allowed] of Object.entries(edges ?? {})) {
          expect(known.has(to as IssueStatus)).toBe(true);
          expect((allowed as readonly string[]).length).toBeGreaterThan(0);
        }
      }
    });

    it('no edge leaves a terminal status', () => {
      for (const terminal of TERMINAL_STATUSES) {
        expect(TRANSITIONS[terminal]).toBeUndefined();
      }
    });

    it('assignment is possible exactly while the issue is still open', () => {
      expect(ASSIGNABLE_STATUSES).toEqual(
        expect.arrayContaining([S.REPORTED, S.ASSIGNED, S.ACCEPTED, S.IN_PROGRESS, S.ESCALATED]),
      );
      for (const closed of [S.RESOLVED, S.VERIFIED, S.CLOSED, S.REJECTED]) {
        expect(ASSIGNABLE_STATUSES).not.toContain(closed);
      }
    });
  });

  describe('allowedTargets', () => {
    it('lists what an assignee can do next', () => {
      expect(allowedTargets(S.ASSIGNED, actors('ASSIGNEE')).sort()).toEqual([S.ACCEPTED, S.IN_PROGRESS].sort());
    });

    it('lists what a supervisor can do next from RESOLVED', () => {
      expect(allowedTargets(S.RESOLVED, actors('SUPERVISOR')).sort()).toEqual(
        [S.VERIFIED, S.CLOSED, S.IN_PROGRESS].sort(),
      );
    });

    it('is empty for a stranger', () => {
      expect(allowedTargets(S.ASSIGNED, actors())).toEqual([]);
    });
  });

  describe('timestampPatch (BR-ISSUE-05)', () => {
    const now = new Date('2026-01-01T10:00:00Z');
    const earlier = new Date('2026-01-01T08:00:00Z');

    it('stamps the milestone for each forward step', () => {
      expect(timestampPatch(S.ASSIGNED, S.ACCEPTED, null, now)).toEqual({ acceptedAt: now });
      expect(timestampPatch(S.ASSIGNED, S.IN_PROGRESS, null, now)).toEqual({ startedAt: now });
      expect(timestampPatch(S.ACCEPTED, S.IN_PROGRESS, null, now)).toEqual({ startedAt: now });
      expect(timestampPatch(S.IN_PROGRESS, S.RESOLVED, earlier, now)).toEqual({ resolvedAt: now });
      expect(timestampPatch(S.RESOLVED, S.VERIFIED, earlier, now)).toEqual({ verifiedAt: now });
      expect(timestampPatch(S.VERIFIED, S.CLOSED, earlier, now)).toEqual({ closedAt: now });
    });

    it('keeps the original start when work resumes after an escalation', () => {
      expect(timestampPatch(S.ESCALATED, S.IN_PROGRESS, earlier, now)).toEqual({});
    });

    it('stamps the start when the issue was escalated before anybody had started it', () => {
      expect(timestampPatch(S.ESCALATED, S.IN_PROGRESS, null, now)).toEqual({ startedAt: now });
    });

    it('restarts the clock when a reassigned issue is started again', () => {
      expect(timestampPatch(S.ASSIGNED, S.IN_PROGRESS, earlier, now)).toEqual({ startedAt: now });
    });

    it('clears resolution and verification on reopen so the timeline is not left lying', () => {
      const cleared = { resolvedAt: null, verifiedAt: null };
      expect(timestampPatch(S.RESOLVED, S.IN_PROGRESS, earlier, now)).toEqual(cleared);
      expect(timestampPatch(S.VERIFIED, S.IN_PROGRESS, earlier, now)).toEqual(cleared);
      // ACCEPTED → RESOLVED skips IN_PROGRESS, so a reopen can be the first real start.
      expect(timestampPatch(S.RESOLVED, S.IN_PROGRESS, null, now)).toEqual({ ...cleared, startedAt: now });
    });

    it('has nothing to stamp for escalation or rejection', () => {
      expect(timestampPatch(S.IN_PROGRESS, S.ESCALATED, earlier, now)).toEqual({});
      expect(timestampPatch(S.ASSIGNED, S.REJECTED, null, now)).toEqual({});
    });
  });
});
