import { Role } from '@prisma/client';

/**
 * Designations are stored as free-form strings in Postgres; this is the closed
 * set the application understands. Hierarchy (low → high):
 *   STUDENT < COORDINATOR < INTERN ≈ CORE < FACULTY < MANAGER
 */
export const DESIGNATIONS = [
  'STUDENT',
  'COORDINATOR',
  'INTERN',
  'CORE',
  'FACULTY',
  'MANAGER',
] as const;

export type Designation = (typeof DESIGNATIONS)[number];

/** Designations a SUPERVISOR may hand out; the rest need an ADMIN. */
export const SUPERVISOR_GRANTABLE_DESIGNATIONS: readonly Designation[] = [
  'STUDENT',
  'COORDINATOR',
  'INTERN',
];

/** Privilege order of roles (used for "cannot grant above your own level"). */
export const ROLE_RANK: Record<Role, number> = {
  CITIZEN: 0,
  STAFF: 1,
  SUPERVISOR: 2,
  ADMIN: 3,
};

export const CALL_TYPES = ['AUDIO', 'VIDEO'] as const;
