import {
  hasDesignation,
  hasRole,
  isSupervisorOrAdmin,
  type CurrentUser,
} from "./useCurrentUser";

type IssueActor = "SUPERVISOR" | "ASSIGNEE" | "MANAGER" | "REPORTER";

type Edges = Record<string, readonly IssueActor[]>;

/** Mirrors `TRANSITIONS` in `apps/api/src/issues/issue-workflow.ts` (BR-ISSUE-02). */
const TRANSITIONS: Record<string, Edges> = {
  REPORTED: { REJECTED: ["SUPERVISOR"] },
  RECEIVED: { REJECTED: ["SUPERVISOR"] },
  ASSIGNED: {
    ACCEPTED: ["ASSIGNEE", "SUPERVISOR"],
    IN_PROGRESS: ["ASSIGNEE", "SUPERVISOR"],
    ESCALATED: ["MANAGER", "SUPERVISOR"],
    REJECTED: ["SUPERVISOR"],
  },
  ACCEPTED: {
    IN_PROGRESS: ["ASSIGNEE", "SUPERVISOR"],
    RESOLVED: ["ASSIGNEE", "SUPERVISOR"],
    ESCALATED: ["MANAGER", "SUPERVISOR"],
    REJECTED: ["SUPERVISOR"],
  },
  IN_PROGRESS: {
    RESOLVED: ["ASSIGNEE", "SUPERVISOR"],
    ESCALATED: ["MANAGER", "SUPERVISOR"],
    REJECTED: ["SUPERVISOR"],
  },
  ESCALATED: {
    IN_PROGRESS: ["ASSIGNEE", "MANAGER", "SUPERVISOR"],
    RESOLVED: ["ASSIGNEE", "MANAGER", "SUPERVISOR"],
    REJECTED: ["SUPERVISOR"],
  },
  RESOLVED: {
    VERIFIED: ["SUPERVISOR"],
    CLOSED: ["SUPERVISOR"],
    IN_PROGRESS: ["REPORTER", "ASSIGNEE", "SUPERVISOR"],
  },
  VERIFIED: {
    CLOSED: ["SUPERVISOR"],
    IN_PROGRESS: ["SUPERVISOR"],
  },
};

export interface StatusOption {
  value: string;
  label: string;
}

export function formatStatusLabel(status?: string | null): string {
  if (!status) return "OPEN";
  return status.replace(/_/g, " ");
}

function labelForTarget(from: string, to: string): string {
  if (to === "IN_PROGRESS" && (from === "RESOLVED" || from === "VERIFIED")) {
    return "Reopen";
  }
  switch (to) {
    case "ACCEPTED":
      return "Accept";
    case "IN_PROGRESS":
      return "In Progress";
    case "RESOLVED":
      return "Mark Resolved";
    case "VERIFIED":
      return "Verify ✓";
    case "CLOSED":
      return "Close";
    case "ESCALATED":
      return "Escalate";
    case "REJECTED":
      return "Reject";
    default:
      return formatStatusLabel(to);
  }
}

export function getAllowedStatusOptions(
  issue: {
    status?: string | null;
    type?: string | null;
    restrictToRole?: string | null;
    assignedToId?: string | null;
    reportedById?: string | null;
  } | null,
  user: CurrentUser | null,
): StatusOption[] {
  if (!issue?.status || !user) return [];

  // BR-ISSUE-04: tasks restricted to a role cannot have status changed by other roles (except ADMIN).
  if (
    issue.type === "TASK" &&
    issue.restrictToRole &&
    !hasRole(user, "ADMIN", issue.restrictToRole)
  ) {
    return [];
  }

  const actors = new Set<IssueActor>();
  if (isSupervisorOrAdmin(user)) actors.add("SUPERVISOR");
  if (issue.assignedToId === user.id) actors.add("ASSIGNEE");
  if (issue.reportedById === user.id) actors.add("REPORTER");
  if (
    hasDesignation(user, "MANAGER") ||
    (hasDesignation(user, "FACULTY", "INTERN", "CORE") &&
      issue.assignedToId &&
      issue.assignedToId !== user.id)
  ) {
    actors.add("MANAGER");
  }

  const edges = TRANSITIONS[issue.status] ?? {};
  return Object.entries(edges)
    .filter(([, allowed]) => allowed.some((actor) => actors.has(actor)))
    .map(([to]) => ({ value: to, label: labelForTarget(issue.status!, to) }));
}
