import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { RealtimeGateway } from './realtime.gateway';
import { WsAuthGuard } from './ws-auth.guard';

const UUID_A = '3f2b8c1e-5d4a-4e7b-9a10-1c2d3e4f5a6b';
const UUID_B = '4a3c9d2f-6e5b-4f8c-8b21-2d3e4f5a6b7c';

const profile = (overrides: Record<string, unknown> = {}) => ({
  id: UUID_A,
  name: 'Alex',
  roles: [Role.STAFF],
  designations: ['COORDINATOR'],
  isActive: true,
  ...overrides,
});

function fakeSocket(opts: { token?: unknown; header?: string; user?: unknown } = {}) {
  return {
    handshake: {
      auth: opts.token === undefined ? {} : { token: opts.token },
      headers: opts.header ? { authorization: opts.header } : {},
    },
    data: opts.user ? { user: opts.user } : {},
    join: vi.fn(),
    disconnect: vi.fn(),
    // What this socket sends to its own user's other tabs.
    emitToOthers: vi.fn(),
    to: vi.fn(function (this: any, room: string) {
      return { emit: (event: string, payload: unknown) => this.emitToOthers(room, event, payload) };
    }),
  } as any;
}

function build() {
  const emit = vi.fn();
  const except = vi.fn((_rooms: unknown) => ({ emit }));
  const to = vi.fn((_rooms: unknown) => ({ emit, except }));
  const prisma: any = {
    user: {
      findUnique: vi.fn(async () => profile()),
      update: vi.fn().mockResolvedValue({}),
    },
    userRelationship: { findMany: vi.fn().mockResolvedValue([]) },
    locationHistory: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn().mockResolvedValue([]),
  };
  const supabase: any = { verifyAccessToken: vi.fn().mockResolvedValue({ id: UUID_A, email: null }) };
  const authorization: any = { canSignal: vi.fn().mockResolvedValue(true) };
  const gateway = new RealtimeGateway(prisma, supabase, authorization);
  /** Rooms with somebody in them: both people have the app open unless a test says otherwise. */
  const rooms = new Map([UUID_A, UUID_B].map((id) => [`user:${id}`, new Set(['socket'])]));
  gateway.server = { to, sockets: { adapter: { rooms } } } as any;
  return { gateway, prisma, supabase, authorization, to, except, emit, rooms };
}

/** Pulls the handshake middleware out of `afterInit`. */
function middlewareOf(gateway: RealtimeGateway) {
  let middleware!: (socket: any, next: (err?: Error) => void) => void;
  gateway.afterInit({ use: (fn: typeof middleware) => (middleware = fn) } as any);
  return (socket: any) =>
    new Promise<Error | undefined>((resolve) => {
      middleware(socket, (err) => resolve(err));
    });
}

describe('RealtimeGateway — handshake authentication', () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  it('accepts a token sent in handshake.auth (the only thing a browser can send)', async () => {
    const socket = fakeSocket({ token: 'good-token' });
    const err = await middlewareOf(h.gateway)(socket);

    expect(err).toBeUndefined();
    expect(h.supabase.verifyAccessToken).toHaveBeenCalledWith('good-token');
    expect(socket.data.user).toEqual({
      sub: UUID_A,
      name: 'Alex',
      roles: [Role.STAFF],
      designations: ['COORDINATOR'],
    });
  });

  it('still accepts a Bearer header for non-browser clients', async () => {
    const socket = fakeSocket({ header: 'Bearer header-token' });
    expect(await middlewareOf(h.gateway)(socket)).toBeUndefined();
    expect(h.supabase.verifyAccessToken).toHaveBeenCalledWith('header-token');
  });

  it('prefers auth.token over the header', async () => {
    await middlewareOf(h.gateway)(fakeSocket({ token: 'from-auth', header: 'Bearer from-header' }));
    expect(h.supabase.verifyAccessToken).toHaveBeenCalledWith('from-auth');
  });

  it.each([
    ['no token at all', fakeSocketArgs({})],
    ['an empty token', fakeSocketArgs({ token: '' })],
    ['a non-string token', fakeSocketArgs({ token: { evil: true } })],
    ['a malformed header', fakeSocketArgs({ header: 'Token abc' })],
  ])('rejects %s with "unauthorized" and never calls Supabase', async (_label, args) => {
    const err = await middlewareOf(h.gateway)(fakeSocket(args));
    expect(err?.message).toBe('unauthorized');
    expect(h.supabase.verifyAccessToken).not.toHaveBeenCalled();
  });

  it('rejects a token Supabase does not accept', async () => {
    h.supabase.verifyAccessToken.mockRejectedValue(new UnauthorizedException());
    const socket = fakeSocket({ token: 'forged' });
    expect((await middlewareOf(h.gateway)(socket))?.message).toBe('unauthorized');
    expect(socket.data.user).toBeUndefined();
  });

  it('tells the client to retry later (not "unauthorized") when Supabase is down', async () => {
    h.supabase.verifyAccessToken.mockRejectedValue(new ServiceUnavailableException());
    expect((await middlewareOf(h.gateway)(fakeSocket({ token: 't' })))?.message).toBe('unavailable');
  });

  it('rejects a valid token whose profile is missing or deactivated', async () => {
    h.prisma.user.findUnique.mockResolvedValue(null);
    expect((await middlewareOf(h.gateway)(fakeSocket({ token: 't' })))?.message).toBe('unauthorized');

    h.prisma.user.findUnique.mockResolvedValue(profile({ isActive: false }));
    expect((await middlewareOf(h.gateway)(fakeSocket({ token: 't' })))?.message).toBe('unauthorized');
  });

  it('takes roles from the database, not from anything the client sent', async () => {
    const socket = fakeSocket({ token: 't' });
    socket.handshake.auth.roles = ['ADMIN'];
    await middlewareOf(h.gateway)(socket);
    expect(socket.data.user.roles).toEqual([Role.STAFF]);
  });
});

/** helper used inside it.each (evaluated before `h` exists) */
function fakeSocketArgs(args: { token?: unknown; header?: string }) {
  return args;
}

describe('RealtimeGateway — rooms on connect', () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  const joined = (socket: any) => socket.join.mock.calls.map((c: any[]) => c[0]).sort();

  it('puts a coordinator in only their own rooms — no hierarchy lookup', async () => {
    const socket = fakeSocket({ user: { sub: UUID_A, name: 'A', roles: [Role.STAFF], designations: ['COORDINATOR'] } });
    await h.gateway.handleConnection(socket);

    expect(joined(socket)).toEqual([`designation:COORDINATOR`, `role:STAFF`, `user:${UUID_A}`].sort());
    expect(h.prisma.userRelationship.findMany).not.toHaveBeenCalled();
  });

  it('a citizen never joins a manager or location room', async () => {
    const socket = fakeSocket({ user: { sub: UUID_A, name: 'C', roles: [Role.CITIZEN], designations: ['STUDENT'] } });
    await h.gateway.handleConnection(socket);
    const rooms = joined(socket);
    expect(rooms.some((r: string) => r.startsWith('managers_of:'))).toBe(false);
    expect(rooms).not.toContain('all_locations');
    expect(rooms).not.toContain('role:SUPERVISOR');
  });

  it('an intern joins managers_of:<each direct report>', async () => {
    h.prisma.userRelationship.findMany.mockResolvedValue([{ subordinateUserId: 'c1' }, { subordinateUserId: 'c2' }]);
    const socket = fakeSocket({ user: { sub: UUID_A, name: 'I', roles: [Role.STAFF], designations: ['INTERN'] } });
    await h.gateway.handleConnection(socket);
    expect(joined(socket)).toEqual(expect.arrayContaining(['managers_of:c1', 'managers_of:c2']));
  });

  it.each([
    ['an admin gets them', [Role.ADMIN], [], true],
    ['a supervisor gets them', [Role.SUPERVISOR], [], true],
    ['a MANAGER, however it is written, gets them', [Role.STAFF], ['Manager'], true],
    ['faculty do not', [Role.STAFF], ['FACULTY'], false],
    ['an intern does not', [Role.STAFF], ['INTERN'], false],
    ['a coordinator does not', [Role.STAFF], ['COORDINATOR'], false],
    ['a citizen does not', [Role.CITIZEN], ['STUDENT'], false],
  ])('live positions of everybody: %s (the same rule as GET /users/:id/location)', async (_who, roles, designations, expected) => {
    const socket = fakeSocket({ user: { sub: UUID_A, name: 'X', roles, designations } });
    await h.gateway.handleConnection(socket);
    expect(joined(socket).includes('all_locations')).toBe(expected);
  });

  it('drops an unauthenticated socket that somehow reached connection', async () => {
    const socket = fakeSocket({});
    await h.gateway.handleConnection(socket);
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(socket.join).not.toHaveBeenCalled();
  });

  it('disconnects (instead of crashing) when the hierarchy lookup fails', async () => {
    h.prisma.userRelationship.findMany.mockRejectedValue(new Error('db down'));
    const socket = fakeSocket({ user: { sub: UUID_A, name: 'M', roles: [Role.SUPERVISOR], designations: [] } });
    await expect(h.gateway.handleConnection(socket)).resolves.toBeUndefined();
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });
});

describe('RealtimeGateway — issue events go only to people who may see the issue', () => {
  const issue = { id: 'i-1', reportedById: 'reporter', assignedToId: 'assignee' };
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  it('is scoped to reporter, assignee, assignee\'s managers, supervisors, admins and MANAGERs — never a global emit', () => {
    h.gateway.emitIssueEvent('issue:updated', issue);

    const rooms = h.to.mock.calls[0][0] as string[];
    expect(rooms.sort()).toEqual(
      [
        'designation:MANAGER',
        'managers_of:assignee',
        'role:ADMIN',
        'role:SUPERVISOR',
        'user:assignee',
        'user:reporter',
      ].sort(),
    );
    expect(h.emit).toHaveBeenCalledWith('issue:updated', issue);
  });

  it('an unassigned issue is only visible to the reporter and supervisors', () => {
    h.gateway.emitIssueEvent('issue:new', { ...issue, assignedToId: null });
    expect((h.to.mock.calls[0][0] as string[]).sort()).toEqual(
      ['designation:MANAGER', 'role:ADMIN', 'role:SUPERVISOR', 'user:reporter'].sort(),
    );
  });

  it('tells the former assignee and their managers to drop a reassigned issue, with nothing but the id', () => {
    h.gateway.emitIssueWithdrawn(issue, 'former');

    expect(h.to).toHaveBeenCalledWith(['user:former', 'managers_of:former']);
    // …unless they may still see it for another reason.
    expect((h.except.mock.calls[0][0] as string[]).sort()).toEqual(
      [
        'designation:MANAGER',
        'managers_of:assignee',
        'role:ADMIN',
        'role:SUPERVISOR',
        'user:assignee',
        'user:reporter',
      ].sort(),
    );
    expect(h.emit).toHaveBeenCalledWith('issue:deleted', 'i-1');
  });

  it('announces a deletion with the bare issue id, to the same audience', () => {
    h.gateway.emitIssueDeleted(issue);
    expect(h.emit).toHaveBeenCalledWith('issue:deleted', 'i-1');
    expect(h.to.mock.calls[0][0]).toContain('user:reporter');
  });

  it('is a no-op before the socket server exists', () => {
    h.gateway.server = undefined as any;
    expect(() => h.gateway.emitIssueEvent('issue:new', issue)).not.toThrow();
    expect(() => h.gateway.emitIssueDeleted(issue)).not.toThrow();
    expect(() => h.gateway.emitIssueWithdrawn(issue, 'former')).not.toThrow();
  });
});

describe('RealtimeGateway — location sharing', () => {
  let h: ReturnType<typeof build>;
  const socket = () =>
    fakeSocket({ user: { sub: UUID_A, name: 'Alex', roles: [Role.STAFF], designations: ['COORDINATOR'] } });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    h = build();
    h.prisma.user.findUnique.mockResolvedValue({ locationSharingEnabled: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([null, 'x', { lat: 1 }, { lat: 200, lng: 0 }, { lat: NaN, lng: 0 }])('rejects an invalid payload %j', async (body) => {
    expect(await h.gateway.handleLocationUpdate(socket(), body)).toEqual({ status: 'invalid' });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('broadcasts only to the sender\'s managers and admins, never to everyone', async () => {
    expect(await h.gateway.handleLocationUpdate(socket(), { lat: 12.9, lng: 77.5, accuracy: 8 })).toEqual({ status: 'ok' });

    expect(h.to).toHaveBeenCalledWith([`managers_of:${UUID_A}`, 'all_locations']);
    expect(h.emit).toHaveBeenCalledWith(
      'location:update',
      expect.objectContaining({ userId: UUID_A, lat: 12.9, lng: 77.5, accuracy: 8 }),
    );
  });

  it('takes the user id from the authenticated socket, not the payload (no spoofing someone else\'s location)', async () => {
    await h.gateway.handleLocationUpdate(socket(), { lat: 1, lng: 2, userId: 'victim' });
    expect(h.emit.mock.calls[0][1].userId).toBe(UUID_A);
  });

  it('does nothing while sharing is switched off', async () => {
    h.prisma.user.findUnique.mockResolvedValue({ locationSharingEnabled: false });
    expect(await h.gateway.handleLocationUpdate(socket(), { lat: 1, lng: 2 })).toEqual({ status: 'sharing_disabled' });
    expect(h.emit).not.toHaveBeenCalled();
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('throttles a flood to one broadcast per 2 s', async () => {
    const s = socket();
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('ok');
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('throttled');

    vi.setSystemTime(Date.now() + 2_100);
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('ok');
    expect(h.emit).toHaveBeenCalledTimes(2);
  });

  it('writes to the database at most every 15 s, not on every tick (was 3 operations per tick)', async () => {
    const s = socket();
    await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 });
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(Date.now() + 2_100);
      await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 });
    }
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(h.emit).toHaveBeenCalledTimes(6); // live map still updates

    vi.setSystemTime(Date.now() + 15_000);
    await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 });
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('re-reads the sharing flag from the DB only every 15 s, then notices it was turned off', async () => {
    const s = socket();
    await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 });
    vi.setSystemTime(Date.now() + 2_100);
    await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 });
    expect(h.prisma.user.findUnique).toHaveBeenCalledTimes(1);

    h.prisma.user.findUnique.mockResolvedValue({ locationSharingEnabled: false });
    vi.setSystemTime(Date.now() + 16_000);
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('sharing_disabled');
  });

  describe('announceSharing (the REST endpoint switched it)', () => {
    it('accepts the very next position, although "off" was remembered a moment ago', async () => {
      h.prisma.user.findUnique.mockResolvedValue({ locationSharingEnabled: false });
      const s = socket();
      expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('sharing_disabled');

      h.gateway.announceSharing(UUID_A, true);
      expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('ok');
    });

    it('refuses the very next position after switching off, and the one after switching on again gets through', async () => {
      const s = socket();
      expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('ok');

      h.gateway.announceSharing(UUID_A, false);
      vi.setSystemTime(Date.now() + 100);
      expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('sharing_disabled');

      h.gateway.announceSharing(UUID_A, true);
      expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('ok');
    });

    it('tells the people who may see the person, and only them', () => {
      h.gateway.announceSharing(UUID_A, false);
      expect(h.to).toHaveBeenCalledExactlyOnceWith([`managers_of:${UUID_A}`, 'all_locations']);
      expect(h.emit).toHaveBeenCalledExactlyOnceWith(
        'location:sharing_changed',
        expect.objectContaining({ userId: UUID_A, locationSharingEnabled: false }),
      );
    });

    it('is safe before the socket server exists', () => {
      h.gateway.server = undefined as any;
      expect(() => h.gateway.announceSharing(UUID_A, true)).not.toThrow();
    });
  });

  it('notices sharing being switched ON by another instance within ~2 s (the first fix is not lost for long)', async () => {
    h.prisma.user.findUnique.mockResolvedValue({ locationSharingEnabled: false });
    const s = socket();
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('sharing_disabled');

    // Another instance flips the flag in the database; this process is not told.
    h.prisma.user.findUnique.mockResolvedValue({ locationSharingEnabled: true });

    // Inside the 2 s window the "off" answer is reused, so a flood of updates costs one read, not many.
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('sharing_disabled');
    expect(h.prisma.user.findUnique).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 2_100);
    expect((await h.gateway.handleLocationUpdate(s, { lat: 1, lng: 2 })).status).toBe('ok');
  });

  describe('location:sharing_changed', () => {
    it('validates the payload', async () => {
      expect(await h.gateway.handleLocationSharingChanged(socket(), { enabled: 'yes' })).toEqual({ status: 'invalid' });
    });

    it('persists a real change and tells only managers/admins', async () => {
      const res = await h.gateway.handleLocationSharingChanged(socket(), { enabled: true });

      expect(res).toEqual({ status: 'ok', locationSharingEnabled: true });
      expect(h.prisma.user.update).toHaveBeenCalledWith({
        where: { id: UUID_A },
        data: { locationSharingEnabled: true },
      });
      expect(h.to).toHaveBeenCalledWith([`managers_of:${UUID_A}`, 'all_locations']);
    });

    it('is a free no-op when the client re-sends the state it already has', async () => {
      const s = socket();
      await h.gateway.handleLocationSharingChanged(s, { enabled: true });
      h.prisma.user.update.mockClear();
      h.emit.mockClear();

      for (let i = 0; i < 10; i++) await h.gateway.handleLocationSharingChanged(s, { enabled: true });

      expect(h.prisma.user.update).not.toHaveBeenCalled();
      expect(h.emit).not.toHaveBeenCalled();
    });
  });
});

describe('RealtimeGateway — WebRTC signalling relay', () => {
  let h: ReturnType<typeof build>;
  const socket = () =>
    fakeSocket({ user: { sub: UUID_A, name: 'Alex Caller', roles: [Role.STAFF], designations: ['COORDINATOR'] } });
  const offer = { type: 'offer', sdp: 'v=0' };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    h = build();
    h.prisma.user.findUnique.mockResolvedValue({ id: UUID_B, roles: [Role.STAFF], designations: ['INTERN'], isActive: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('relays to the target\'s private room with a server-derived caller name', async () => {
    const res = await h.gateway.handleCallSignal(socket(), {
      targetUserId: UUID_B,
      signal: offer,
      isVideo: true,
      callerName: 'The CEO', // forged
    });

    expect(res).toEqual({ status: 'ok' });
    expect(h.to).toHaveBeenCalledWith(`user:${UUID_B}`);
    expect(h.emit).toHaveBeenCalledWith('call:signal', {
      fromUserId: UUID_A,
      callerName: 'Alex Caller',
      isVideo: true,
      signal: offer,
    });
  });

  it('keeps the offer ahead of the candidates behind it, even while the first lookup is still running', async () => {
    // The lookup for the first message is slow; any later lookup would be fast.
    let answer!: (user: unknown) => void;
    h.prisma.user.findUnique
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ id: UUID_B, roles: [], designations: [], isActive: true });

    const s = socket();
    const sent = ['offer', 'candidate', 'candidate'].map((type, i) =>
      h.gateway.handleCallSignal(s, { targetUserId: UUID_B, callId: UUID_A, signal: { type, n: i } }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.emit).not.toHaveBeenCalled();

    answer({ id: UUID_B, roles: [], designations: [], isActive: true });
    await Promise.all(sent);
    expect(h.emit.mock.calls.map(([, payload]) => payload.signal.n)).toEqual([0, 1, 2]);
    expect(h.emit.mock.calls.every(([, payload]) => payload.callId === UUID_A)).toBe(true);
  });

  it('asks again after a failed lookup instead of remembering the failure', async () => {
    h.prisma.user.findUnique.mockRejectedValueOnce(new Error('db blip'));
    const s = socket();
    await expect(h.gateway.handleCallSignal(s, { targetUserId: UUID_B, signal: offer })).rejects.toThrow('db blip');
    expect((await h.gateway.handleCallSignal(s, { targetUserId: UUID_B, signal: offer })).status).toBe('ok');
  });

  it('tells the caller when the other person is not online, instead of ringing nobody', async () => {
    h.rooms.delete(`user:${UUID_B}`);
    const res = await h.gateway.handleCallSignal(socket(), { targetUserId: UUID_B, signal: offer });
    expect(res).toEqual({ status: 'unavailable' });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('does not reveal to somebody who may not call them whether a person is online', async () => {
    h.authorization.canSignal.mockResolvedValue(false);
    h.rooms.delete(`user:${UUID_B}`);
    expect(await h.gateway.handleCallSignal(socket(), { targetUserId: UUID_B, signal: offer })).toEqual({ status: 'forbidden' });
  });

  it('rejects malformed payloads (non-UUID target, unknown signal type)', async () => {
    expect(await h.gateway.handleCallSignal(socket(), { targetUserId: 'admin', signal: offer })).toEqual({ status: 'invalid' });
    expect(await h.gateway.handleCallSignal(socket(), { targetUserId: UUID_B, signal: { type: 'exec' } })).toEqual({ status: 'invalid' });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('refuses when the call policy does not allow the pair, and delivers nothing', async () => {
    h.authorization.canSignal.mockResolvedValue(false);
    expect(await h.gateway.handleCallSignal(socket(), { targetUserId: UUID_B, signal: offer })).toEqual({ status: 'forbidden' });
    expect(h.emit).not.toHaveBeenCalled();
  });

  it('refuses a deactivated or unknown target', async () => {
    h.prisma.user.findUnique.mockResolvedValue({ id: UUID_B, roles: [], designations: [], isActive: false });
    expect((await h.gateway.handleCallSignal(socket(), { targetUserId: UUID_B, signal: offer })).status).toBe('forbidden');

    h = build();
    h.prisma.user.findUnique.mockResolvedValue(null);
    expect((await h.gateway.handleCallSignal(socket(), { targetUserId: UUID_B, signal: offer })).status).toBe('forbidden');
  });

  it('caches the policy decision so an ICE burst does not hammer the database', async () => {
    const s = socket();
    for (let i = 0; i < 20; i++) {
      await h.gateway.handleCallSignal(s, { targetUserId: UUID_B, signal: { type: 'candidate', candidate: `c${i}` } });
    }
    expect(h.prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(h.authorization.canSignal).toHaveBeenCalledTimes(1);
    expect(h.emit).toHaveBeenCalledTimes(20);
  });

  it('rate-limits a flood (60 per 5 s) and recovers afterwards', async () => {
    const s = socket();
    const results: string[] = [];
    for (let i = 0; i < 65; i++) {
      results.push((await h.gateway.handleCallSignal(s, { targetUserId: UUID_B, signal: offer })).status);
    }
    expect(results.filter((r) => r === 'ok')).toHaveLength(60);
    expect(results.filter((r) => r === 'rate_limited')).toHaveLength(5);

    vi.setSystemTime(Date.now() + 5_100);
    expect((await h.gateway.handleCallSignal(s, { targetUserId: UUID_B, signal: offer })).status).toBe('ok');
  });

  it.each([
    ['call:accept', 'handleCallAccept', 'call:accepted'],
    ['call:reject', 'handleCallReject', 'call:rejected'],
  ] as const)('%s notifies the caller with the responder id taken from the socket', async (_name, method, event) => {
    const res = await (h.gateway as any)[method](socket(), { callerId: UUID_B });
    expect(res).toEqual({ status: 'ok' });
    expect(h.to).toHaveBeenCalledWith(`user:${UUID_B}`);
    expect(h.emit).toHaveBeenCalledWith(event, { responderId: UUID_A });
  });

  it.each(['handleCallAccept', 'handleCallReject'] as const)(
    '%s stops the ringing in the same person\'s other tabs, not in the tab that answered',
    async (method) => {
      const s = socket();
      await (h.gateway as any)[method](s, { callerId: UUID_B, callId: UUID_B, reason: 'declined' });
      expect(s.emitToOthers).toHaveBeenCalledExactlyOnceWith(`user:${UUID_A}`, 'call:handled', {
        peerId: UUID_B,
        callId: UUID_B,
      });
      expect(h.emit).toHaveBeenCalledWith(expect.any(String), {
        responderId: UUID_A,
        callId: UUID_B,
        reason: 'declined',
      });
    },
  );

  it('call:accept validates and is policy-checked too', async () => {
    expect(await h.gateway.handleCallAccept(socket(), { callerId: 'nope' })).toEqual({ status: 'invalid' });
    h.authorization.canSignal.mockResolvedValue(false);
    expect(await h.gateway.handleCallAccept(socket(), { callerId: UUID_B })).toEqual({ status: 'forbidden' });
  });
});

describe('WsAuthGuard', () => {
  const contextFor = (client: unknown) =>
    ({ switchToWs: () => ({ getClient: () => client }) }) as unknown as ExecutionContext;
  const guard = new WsAuthGuard();

  it('lets an authenticated socket through', () => {
    expect(guard.canActivate(contextFor({ data: { user: { sub: 'x' } } }))).toBe(true);
  });

  it('refuses a socket the handshake did not authenticate', () => {
    expect(() => guard.canActivate(contextFor({ data: {} }))).toThrow(WsException);
    expect(() => guard.canActivate(contextFor({}))).toThrow(WsException);
  });
});
