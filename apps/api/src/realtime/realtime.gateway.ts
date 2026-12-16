import { Logger, UseGuards } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { Server, Socket } from 'socket.io';
import { AuthorizationService } from '../auth/authorization.service';
import { extractBearerToken } from '../common/bearer';
import { isAllowedOrigin } from '../common/env';
import { SupabaseAdminService } from '../common/supabase-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  parseCallPeerPayload,
  parseCallSignalPayload,
  parseLocationPayload,
  parseSharingPayload,
} from './payloads';
import { WsAuthGuard } from './ws-auth.guard';

/** The verified principal attached to every authenticated socket. */
export interface SocketUser {
  sub: string;
  name: string;
  roles: Role[];
  designations: string[];
}

interface SharingState {
  enabled: boolean;
  checkedAt: number;
}

const LOCATION_MIN_INTERVAL_MS = 2_000; // max broadcast rate per user
const LOCATION_PERSIST_INTERVAL_MS = 15_000; // DB writes + sharing-flag re-check
const SIGNAL_WINDOW_MS = 5_000;
const SIGNAL_MAX_PER_WINDOW = 60; // ICE candidates arrive in bursts
const PAIR_CACHE_TTL_MS = 60_000;
const MAP_SOFT_LIMIT = 5_000;

const HIERARCHY_DESIGNATIONS = ['MANAGER', 'FACULTY', 'INTERN', 'CORE'];

/**
 * Who sees everybody's position. The same people as in
 * AuthorizationService.canViewUserLocation, so the live map moves for exactly
 * those who can also open it.
 */
function canSeeAllLocations(user: SocketUser): boolean {
  return (
    user.roles.includes(Role.SUPERVISOR) ||
    user.roles.includes(Role.ADMIN) ||
    user.designations.some((d) => d.toUpperCase() === 'MANAGER')
  );
}

/** Whether this user can legitimately be somebody's manager in the hierarchy. */
function canManageOthers(user: SocketUser): boolean {
  return (
    user.roles.includes(Role.SUPERVISOR) ||
    user.roles.includes(Role.ADMIN) ||
    user.designations.some((d) => HIERARCHY_DESIGNATIONS.includes(d.toUpperCase()))
  );
}

@WebSocketGateway({
  cors: {
    // Allow-list, evaluated per request (never `*`).
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
      callback(null, isAllowedOrigin(origin)),
  },
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  // Small in-process throttles; entries are tiny and bounded by MAP_SOFT_LIMIT.
  private readonly lastBroadcastAt = new Map<string, number>();
  private readonly lastPersistAt = new Map<string, number>();
  private readonly sharing = new Map<string, SharingState>();
  private readonly signalWindow = new Map<string, { start: number; count: number }>();
  private readonly pairCache = new Map<string, { allowed: Promise<boolean>; expires: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseAdminService,
    private readonly authorization: AuthorizationService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Handshake authentication
  //
  // Browsers cannot attach an Authorization header to a WebSocket, so the web
  // client sends the access token in `handshake.auth.token`. (A Bearer header
  // is still accepted for non-browser clients.) The token is verified once
  // here; every later message trusts `socket.data.user`.
  // ─────────────────────────────────────────────────────────────────────────
  afterInit(server: Server) {
    server.use((socket, next) => {
      this.authenticate(socket).then(
        () => next(),
        (err: Error) => next(err),
      );
    });
  }

  private extractToken(socket: Socket): string | undefined {
    const auth = socket.handshake.auth as { token?: unknown } | undefined;
    if (typeof auth?.token === 'string' && auth.token.length > 0) return auth.token;
    return extractBearerToken(socket.handshake.headers.authorization);
  }

  private async authenticate(socket: Socket): Promise<void> {
    const token = this.extractToken(socket);
    if (!token) throw new Error('unauthorized');

    let userId: string;
    try {
      userId = (await this.supabase.verifyAccessToken(token)).id;
    } catch (err) {
      // 401 → bad token; 503 → provider down (client may retry later).
      const status = (err as { getStatus?: () => number }).getStatus?.();
      throw new Error(status === 503 ? 'unavailable' : 'unauthorized');
    }

    const dbUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, roles: true, designations: true, isActive: true },
    });
    if (!dbUser?.isActive) throw new Error('unauthorized');

    const user: SocketUser = {
      sub: dbUser.id,
      name: dbUser.name,
      roles: dbUser.roles,
      designations: dbUser.designations,
    };
    socket.data.user = user;
  }

  async handleConnection(client: Socket) {
    const user = client.data.user as SocketUser | undefined;
    if (!user) {
      client.disconnect(true);
      return;
    }

    try {
      void client.join(`user:${user.sub}`);
      for (const role of user.roles) void client.join(`role:${role}`);
      for (const designation of user.designations) {
        void client.join(`designation:${designation.toUpperCase()}`);
      }
      if (canSeeAllLocations(user)) void client.join('all_locations');

      // Rooms for the people this user manages — only for users who can manage.
      if (canManageOthers(user)) {
        const subordinates = await this.prisma.userRelationship.findMany({
          where: { managerUserId: user.sub },
          select: { subordinateUserId: true },
        });
        for (const rel of subordinates) void client.join(`managers_of:${rel.subordinateUserId}`);
      }
    } catch (err) {
      this.logger.warn(`Could not set up rooms for socket: ${(err as Error).message}`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const user = client.data?.user as SocketUser | undefined;
    if (user) this.logger.debug(`Socket disconnected: ${user.sub}`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Issue events — delivered only to people who may see the issue
  //
  // Mirrors AuthorizationService.getIssueVisibilityFilter: reporter, assignee,
  // the assignee's managers, supervisors/admins and MANAGER designations.
  // ─────────────────────────────────────────────────────────────────────────
  private issueAudience(issue: { reportedById: string; assignedToId: string | null }): string[] {
    const rooms = new Set<string>([
      'role:SUPERVISOR',
      'role:ADMIN',
      'designation:MANAGER',
      `user:${issue.reportedById}`,
    ]);
    if (issue.assignedToId) {
      rooms.add(`user:${issue.assignedToId}`);
      rooms.add(`managers_of:${issue.assignedToId}`);
    }
    return [...rooms];
  }

  emitIssueEvent(
    event: 'issue:new' | 'issue:updated',
    issue: { reportedById: string; assignedToId: string | null },
  ): void {
    this.server?.to(this.issueAudience(issue)).emit(event, issue);
  }

  /** The payload is the bare issue id (what the web handlers already expect). */
  emitIssueDeleted(issue: {
    id: string;
    reportedById: string;
    assignedToId: string | null;
  }): void {
    this.server?.to(this.issueAudience(issue)).emit('issue:deleted', issue.id);
  }

  /**
   * After a reassignment: tells everyone who could see the issue only through its
   * former assignee to drop it. For them it no longer exists (the REST API answers
   * 404 from now on), so they get the same event as for a deletion, and like a
   * deletion it carries nothing but the id.
   */
  emitIssueWithdrawn(
    issue: { id: string; reportedById: string; assignedToId: string | null },
    formerAssigneeId: string,
  ): void {
    this.server
      ?.to([`user:${formerAssigneeId}`, `managers_of:${formerAssigneeId}`])
      .except(this.issueAudience(issue))
      .emit('issue:deleted', issue.id);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Location sharing
  // ─────────────────────────────────────────────────────────────────────────

  private bounded<K, V>(map: Map<K, V>): Map<K, V> {
    if (map.size > MAP_SOFT_LIMIT) map.clear();
    return map;
  }

  /**
   * Cached `locationSharingEnabled`. An "on" answer is trusted for 15 s, an "off"
   * answer only for 2 s, in case the flag was changed somewhere this process does
   * not see (another instance, the database). Switching through the API updates
   * the cache at once, see {@link announceSharing}.
   */
  private async isSharingEnabled(userId: string, now: number): Promise<boolean> {
    const cached = this.sharing.get(userId);
    const ttl = cached?.enabled ? LOCATION_PERSIST_INTERVAL_MS : LOCATION_MIN_INTERVAL_MS;
    if (cached && now - cached.checkedAt < ttl) return cached.enabled;

    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locationSharingEnabled: true },
    });
    const enabled = !!row?.locationSharingEnabled;
    this.bounded(this.sharing).set(userId, { enabled, checkedAt: now });
    return enabled;
  }

  /**
   * Called after `locationSharingEnabled` was stored, by the REST endpoint and by
   * the socket message alike: this process must act on it immediately (the very
   * next position is accepted, or refused) and everybody who may see the person
   * is told.
   */
  announceSharing(userId: string, enabled: boolean): void {
    const now = Date.now();
    this.bounded(this.sharing).set(userId, { enabled, checkedAt: now });
    // Somebody who switches off and on again reappears with the very next position.
    this.lastBroadcastAt.delete(userId);
    this.server?.to([`managers_of:${userId}`, 'all_locations']).emit('location:sharing_changed', {
      userId,
      locationSharingEnabled: enabled,
      timestamp: new Date(now).toISOString(),
    });
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('location:update')
  async handleLocationUpdate(@ConnectedSocket() client: Socket, @MessageBody() body: unknown) {
    const user = client.data.user as SocketUser;

    const data = parseLocationPayload(body);
    if (!data) return { status: 'invalid' };

    const now = Date.now();
    if (now - (this.lastBroadcastAt.get(user.sub) ?? 0) < LOCATION_MIN_INTERVAL_MS) {
      return { status: 'throttled' };
    }

    if (!(await this.isSharingEnabled(user.sub, now))) {
      return { status: 'sharing_disabled' };
    }
    this.bounded(this.lastBroadcastAt).set(user.sub, now);

    // Persist (history + lastLocationAt) at most every 15 s per user.
    if (now - (this.lastPersistAt.get(user.sub) ?? 0) >= LOCATION_PERSIST_INTERVAL_MS) {
      this.bounded(this.lastPersistAt).set(user.sub, now);
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: user.sub },
          data: { lastLocationAt: new Date(now) },
        }),
        this.prisma.locationHistory.create({
          data: {
            userId: user.sub,
            latitude: data.lat,
            longitude: data.lng,
            accuracy: data.accuracy,
          },
        }),
      ]);
    }

    const locationData = {
      userId: user.sub,
      lat: data.lat,
      lng: data.lng,
      accuracy: data.accuracy,
      timestamp: new Date(now).toISOString(),
    };
    // Direct managers and those who may see everybody's position (BR-COMMS-01).
    this.server.to([`managers_of:${user.sub}`, 'all_locations']).emit('location:update', locationData);

    return { status: 'ok' };
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('location:sharing_changed')
  async handleLocationSharingChanged(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ) {
    const user = client.data.user as SocketUser;
    const data = parseSharingPayload(body);
    if (!data) return { status: 'invalid' };

    const now = Date.now();
    const cached = this.sharing.get(user.sub);
    // Re-sending the current state costs nothing (no DB write, no broadcast).
    if (cached && cached.enabled === data.enabled && now - cached.checkedAt < LOCATION_PERSIST_INTERVAL_MS) {
      return { status: 'ok', locationSharingEnabled: data.enabled };
    }

    await this.prisma.user.update({
      where: { id: user.sub },
      data: { locationSharingEnabled: data.enabled },
    });
    this.announceSharing(user.sub, data.enabled);

    return { status: 'ok', locationSharingEnabled: data.enabled };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // WebRTC signalling relay
  //
  // Only between users the calling policy allows to talk (in either direction),
  // with validated payloads, a per-user rate limit, and the caller's name taken
  // from the authenticated socket — never from the client.
  // ─────────────────────────────────────────────────────────────────────────

  private signalRateLimited(userId: string, now: number): boolean {
    const window = this.signalWindow.get(userId);
    if (!window || now - window.start > SIGNAL_WINDOW_MS) {
      this.bounded(this.signalWindow).set(userId, { start: now, count: 1 });
      return false;
    }
    window.count += 1;
    return window.count > SIGNAL_MAX_PER_WINDOW;
  }

  /**
   * The pending answer itself is cached, not just the result: an offer and the
   * ICE candidates right behind it then wait for the same lookup and are relayed
   * in the order they arrived. With separate lookups a candidate could overtake
   * the offer.
   */
  private canTalkTo(user: SocketUser, otherUserId: string, now: number): Promise<boolean> {
    const key = `${user.sub}>${otherUserId}`;
    const hit = this.pairCache.get(key);
    if (hit && hit.expires > now) return hit.allowed;

    const allowed = this.lookUpCanTalkTo(user, otherUserId);
    this.bounded(this.pairCache).set(key, { allowed, expires: now + PAIR_CACHE_TTL_MS });
    // A failed lookup is not an answer: the next message asks again.
    allowed.catch(() => this.pairCache.delete(key));
    return allowed;
  }

  private async lookUpCanTalkTo(user: SocketUser, otherUserId: string): Promise<boolean> {
    const other = await this.prisma.user.findUnique({
      where: { id: otherUserId },
      select: { id: true, roles: true, designations: true, isActive: true },
    });
    return (
      !!other?.isActive &&
      (await this.authorization.canSignal(
        { userId: user.sub, roles: user.roles, designations: user.designations },
        other,
      ))
    );
  }

  /** Whether the person has the web app open anywhere (on this instance, `ISSUE-12`). */
  private isOnline(userId: string): boolean {
    return (this.server.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0) > 0;
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('call:signal')
  async handleCallSignal(@ConnectedSocket() client: Socket, @MessageBody() body: unknown) {
    const user = client.data.user as SocketUser;
    const data = parseCallSignalPayload(body);
    if (!data) return { status: 'invalid' };

    const now = Date.now();
    if (this.signalRateLimited(user.sub, now)) return { status: 'rate_limited' };
    if (!(await this.canTalkTo(user, data.targetUserId, now))) return { status: 'forbidden' };
    // Say so instead of letting the caller listen to a phone that does not ring.
    if (data.signal.type === 'offer' && !this.isOnline(data.targetUserId)) {
      return { status: 'unavailable' };
    }

    this.server.to(`user:${data.targetUserId}`).emit('call:signal', {
      fromUserId: user.sub,
      callId: data.callId,
      callerName: user.name,
      isVideo: data.isVideo,
      signal: data.signal,
    });
    return { status: 'ok' };
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('call:accept')
  async handleCallAccept(@ConnectedSocket() client: Socket, @MessageBody() body: unknown) {
    return this.relayCallDecision(client, body, 'call:accepted');
  }

  @UseGuards(WsAuthGuard)
  @SubscribeMessage('call:reject')
  async handleCallReject(@ConnectedSocket() client: Socket, @MessageBody() body: unknown) {
    return this.relayCallDecision(client, body, 'call:rejected');
  }

  private async relayCallDecision(
    client: Socket,
    body: unknown,
    event: 'call:accepted' | 'call:rejected',
  ) {
    const user = client.data.user as SocketUser;
    const data = parseCallPeerPayload(body);
    if (!data) return { status: 'invalid' };

    const now = Date.now();
    if (this.signalRateLimited(user.sub, now)) return { status: 'rate_limited' };
    if (!(await this.canTalkTo(user, data.callerId, now))) return { status: 'forbidden' };

    this.server.to(`user:${data.callerId}`).emit(event, {
      responderId: user.sub,
      callId: data.callId,
      reason: data.reason,
    });
    // The call rings in every tab and on every device of this person; once one of
    // them has dealt with it, the others stop.
    client.to(`user:${user.sub}`).emit('call:handled', {
      peerId: data.callerId,
      callId: data.callId,
    });
    return { status: 'ok' };
  }
}
