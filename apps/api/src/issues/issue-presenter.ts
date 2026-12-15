import type { Prisma } from '@prisma/client';

/** Shape of the people embedded in an issue (kept identical to the old payloads). */
const PARTY_SELECT = { id: true, name: true, designations: true, phone: true } as const;
const UPLOADER_SELECT = { id: true, name: true, designations: true } as const;

/** What `GET /issues` returns per row — and what is pushed over the socket. */
export const ISSUE_LIST_INCLUDE = {
  reportedBy: { select: PARTY_SELECT },
  assignedTo: { select: PARTY_SELECT },
  attachments: {
    include: { uploadedBy: { select: UPLOADER_SELECT } },
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.IssueInclude;

/** What `GET /issues/:id` returns: the list shape plus the status timeline. */
export const ISSUE_DETAIL_INCLUDE = {
  ...ISSUE_LIST_INCLUDE,
  history: {
    orderBy: { createdAt: 'asc' },
    include: { changedBy: { select: UPLOADER_SELECT } },
  },
} satisfies Prisma.IssueInclude;

export interface AttachmentUrlSigner {
  sign(fileUrl: string): string;
}

interface AttachmentRow {
  fileUrl: string;
  fileSize: bigint | null;
}

type PresentedAttachment<A> = Omit<A, 'fileSize'> & { fileSize: number | null };

export type Presented<T> = T extends { attachments: Array<infer A> }
  ? Omit<T, 'attachments'> & { attachments: Array<PresentedAttachment<A>> }
  : T;

/**
 * Turns a Prisma issue into an API payload: attachment URLs become short-lived
 * signed URLs (only issues the caller may see ever reach this function) and
 * BigInt sizes become numbers so nothing depends on a global JSON patch.
 */
export function presentIssue<T extends { attachments?: AttachmentRow[] }>(
  issue: T,
  signer: AttachmentUrlSigner,
): Presented<T> {
  if (!issue.attachments) return issue as Presented<T>;
  return {
    ...issue,
    attachments: issue.attachments.map((attachment) => ({
      ...attachment,
      fileUrl: signer.sign(attachment.fileUrl),
      fileSize: attachment.fileSize == null ? null : Number(attachment.fileSize),
    })),
  } as Presented<T>;
}
