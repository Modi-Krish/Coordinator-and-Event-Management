import type { Role } from '@prisma/client';

/**
 * The authenticated principal placed on `req.user` by `JwtAuthGuard`
 * (and on `socket.data.user` by the realtime handshake, under `sub`).
 */
export interface AuthUser {
  userId: string;
  roles: Role[];
  designations: string[];
  email?: string;
  name?: string;
  isActive?: boolean;
}
