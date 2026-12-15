/**
 * Adds an issue to a list, or replaces the copy that is already there.
 *
 * Use it for both `issue:new` and `issue:updated`: the page may have loaded the
 * issue just before its event arrives (adding it blindly would show it twice),
 * and an update can be the first this user hears of an issue, because it was
 * just assigned to them.
 */
export function upsertIssue<T extends { id: string }>(issues: T[], issue: T): T[] {
  return issues.some((i) => i.id === issue.id)
    ? issues.map((i) => (i.id === issue.id ? issue : i))
    : [issue, ...issues];
}
