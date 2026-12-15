import { Prisma } from '@prisma/client';

/** P2002 — a unique constraint (e.g. User.email) was violated. */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
