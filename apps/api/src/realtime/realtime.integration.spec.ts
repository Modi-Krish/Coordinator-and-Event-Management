import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Role } from '@prisma/client';
import { io, type Socket } from 'socket.io-client';
import { AuthorizationService } from '../auth/authorization.service';
import { SupabaseAdminService } from '../common/supabase-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from './realtime.gateway';

/**
 * A REAL Socket.IO server (the actual gateway, over a real HTTP listener on an
 * ephemeral port) with a REAL socket.io-client — only the database and the
 * identity provider are doubles. This is the path the browser takes, and the
 * one that was silently broken before: the client authenticates through the
 * handshake `auth` payload, and events reach only the rooms they should.
 */

const ID = {
  citizen: '11111111-1111-4111-8111-111111111111',
  otherCitizen: '12121212-1212-4212-8212-121212121212',
  coordinator: '22222222-2222-4222-8222-222222222222',
  otherCoordinator: '23232323-2323-4232-8232-232323232323',
  intern: '33333333-3333-4333-8333-333333333333',
  supervisor: '44444444-4444-4444-8444-444444444444',
  admin: '55555555-5555-4555-8555-555555555555',
  inactive: '66666666-6666-4666-8666-666666666666',
};

interface Profile {
  id: string;
  name: string;
  roles: Role[];
  designations: string[];
  isActive: boolean;
  locationSharingEnabled: boolean;
}

const profile = (
  id: string,
  name: string,
  roles: Role[],
  designations: string[] = [],
  extra: Partial<Profile> = {},
): Profile => ({ id, name, roles, designations, isActive: true, locationSharingEnabled: true, ...extra });

const PROFILES: Record<string, Profile> = {
  [ID.citizen]: profile(ID.citizen, 'Cleo Citizen', [Role.CITIZEN], ['STUDENT']),
  [ID.otherCitizen]: profile(ID.otherCitizen, 'Other Citizen', [Role.CITIZEN], ['STUDENT']),
  [ID.coordinator]: profile(ID.coordinator, 'Cora Coordinator', [Role.STAFF], ['COORDINATOR']),
  [ID.otherCoordinator]: profile(ID.otherCoordinator, 'Cal Coordinator', [Role.STAFF], ['COORDINATOR']),
  [ID.intern]: profile(ID.intern, 'Ian Intern', [Role.STAFF], ['INTERN']),
  [ID.supervisor]: profile(ID.supervisor, 'Sam Supervisor', [Role.SUPERVISOR]),
  [ID.admin]: profile(ID.admin, 'Ada Admin', [Role.ADMIN]),
  [ID.inactive]: profile(ID.inactive, 'Gone', [Role.STAFF], [], { isActive: false }),
};

/** manager → direct reports */
const HIERARCHY: Record<string, string[]> = { [ID.intern]: [ID.coordinator] };

describe('Realtime gateway over a real Socket.IO connection', () => {
  let app: INestApplication;
  let gateway: RealtimeGateway;
  let url: string;
  const sockets: Socket[] = [];

  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: any) => PROFILES[where.id] ?? null),
      update: vi.fn().mockResolvedValue({}),
    },
    userRelationship: {
      findMany: vi.fn(async ({ where }: any) =>
        (HIERARCHY[where.managerUserId] ?? []).map((subordinateUserId) => ({ subordinateUserId })),
      ),
    },
    locationHistory: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn().mockResolvedValue([]),
  };
  const supabase = {
    verifyAccessToken: vi.fn(async (token: string) => {
      if (token.startsWith('good:')) return { id: token.slice(5), email: null };
      throw new UnauthorizedException('Invalid or expired token');
    }),
  };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WEB_ORIGIN = 'https://app.example.com';

    const moduleRef = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        { provide: PrismaService, useValue: prisma },
        { provide: SupabaseAdminService, useValue: supabase },
        { provide: AuthorizationService, useValue: { canSignal: vi.fn().mockResolvedValue(true) } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    gateway = app.get(RealtimeGateway);
    const address = app.getHttpServer().address() as { port: number };
    url = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.close();
    await app.close();
  });

  /** Connects the way the browser does: token in the handshake `auth` payload. */
  function connect(token: string | undefined, options: Record<string, unknown> = {}): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = io(url, {
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
        auth: token === undefined ? {} : { token },
        ...options,
      });
      sockets.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (err) => {
        socket.close();
        reject(err);
      });
    });
  }

  const as = (id: string) => connect(`good:${id}`);

  /** Waits for rooms to be joined (joins happen right after the connect event). */
  const settle = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));

  const nextEvent = <T = unknown>(socket: Socket, event: string, ms = 1500) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for "${event}"`)), ms);
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  /** Resolves true if the event arrived within `ms`, false otherwise. */
  const arrives = (socket: Socket, event: string, ms = 250) =>
    nextEvent(socket, event, ms).then(
      () => true,
      () => false,
    );

  // ───────────────────────────────────────────────────────────────────────
  describe('handshake authentication', () => {
    it('connects with a token in handshake.auth (what a browser sends)', async () => {
      const socket = await as(ID.coordinator);
      expect(socket.connected).toBe(true);
    });

    it('still connects with a Bearer header (non-browser clients)', async () => {
      const socket = await connect(undefined, {
        extraHeaders: { Authorization: `Bearer good:${ID.coordinator}` },
      });
      expect(socket.connected).toBe(true);
    });

    it('is refused without a token', async () => {
      await expect(connect(undefined)).rejects.toThrow('unauthorized');
    });

    it('is refused with a token the identity provider rejects', async () => {
      await expect(connect('forged-token')).rejects.toThrow('unauthorized');
    });

    it('is refused for a deactivated account even with a valid token', async () => {
      await expect(as(ID.inactive)).rejects.toThrow('unauthorized');
    });

    it('is refused when the profile does not exist', async () => {
      await expect(as('99999999-9999-4999-8999-999999999999')).rejects.toThrow('unauthorized');
    });

    it('tells the client to retry later when the identity provider is down', async () => {
      const { ServiceUnavailableException } = await import('@nestjs/common');
      supabase.verifyAccessToken.mockRejectedValueOnce(new ServiceUnavailableException());
      await expect(as(ID.coordinator)).rejects.toThrow('unavailable');
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('issue events are delivered only to people who may see the issue', () => {
    const issue = (overrides: Record<string, unknown> = {}) => ({
      id: 'issue-1',
      title: 'Broken light',
      reportedById: ID.citizen,
      assignedToId: ID.coordinator,
      ...overrides,
    });

    it('reaches reporter, assignee, the assignee\'s manager, supervisors and admins — and nobody else', async () => {
      const [citizen, coordinator, intern, supervisor, admin, otherCitizen, otherCoordinator] = await Promise.all([
        as(ID.citizen),
        as(ID.coordinator),
        as(ID.intern),
        as(ID.supervisor),
        as(ID.admin),
        as(ID.otherCitizen),
        as(ID.otherCoordinator),
      ]);
      await settle();

      const insiders = [citizen, coordinator, intern, supervisor, admin].map((s) => nextEvent(s, 'issue:updated'));
      const outsiders = [otherCitizen, otherCoordinator].map((s) => arrives(s, 'issue:updated'));

      gateway.emitIssueEvent('issue:updated', issue());

      for (const payload of await Promise.all(insiders)) {
        expect(payload).toMatchObject({ id: 'issue-1', title: 'Broken light' });
      }
      expect(await Promise.all(outsiders)).toEqual([false, false]);
    });

    it('a citizen never receives another citizen\'s new report', async () => {
      const [owner, stranger] = await Promise.all([as(ID.citizen), as(ID.otherCitizen)]);
      await settle();

      const received = arrives(stranger, 'issue:new');
      const ownerGets = nextEvent(owner, 'issue:new');
      gateway.emitIssueEvent('issue:new', issue({ assignedToId: null }));

      await ownerGets;
      expect(await received).toBe(false);
    });

    it('deletions carry only the id and obey the same audience', async () => {
      const [citizen, stranger] = await Promise.all([as(ID.citizen), as(ID.otherCitizen)]);
      await settle();

      const deleted = nextEvent<string>(citizen, 'issue:deleted');
      const leaked = arrives(stranger, 'issue:deleted');
      gateway.emitIssueDeleted({ id: 'issue-1', reportedById: ID.citizen, assignedToId: null });

      expect(await deleted).toBe('issue-1');
      expect(await leaked).toBe(false);
    });

    it('after a reassignment the former assignee is told to drop it and never receives the updated issue', async () => {
      const [former, stranger] = await Promise.all([as(ID.otherCoordinator), as(ID.otherCitizen)]);
      await settle();

      const dropped = nextEvent<string>(former, 'issue:deleted');
      const contentLeaked = arrives(former, 'issue:updated');
      const strangerHears = arrives(stranger, 'issue:deleted');
      gateway.emitIssueEvent('issue:updated', issue());
      gateway.emitIssueWithdrawn(issue(), ID.otherCoordinator);

      expect(await dropped).toBe('issue-1');
      expect(await contentLeaked).toBe(false);
      expect(await strangerHears).toBe(false);
    });

    it('a former assignee who may still see it (here: as the reporter) keeps it', async () => {
      const [reporter, supervisor] = await Promise.all([as(ID.otherCoordinator), as(ID.supervisor)]);
      await settle();

      const reassigned = issue({ reportedById: ID.otherCoordinator });
      const updated = nextEvent(reporter, 'issue:updated');
      const dropped = [reporter, supervisor].map((s) => arrives(s, 'issue:deleted'));
      gateway.emitIssueEvent('issue:updated', reassigned);
      gateway.emitIssueWithdrawn(reassigned, ID.otherCoordinator);

      expect(await updated).toMatchObject({ id: 'issue-1' });
      expect(await Promise.all(dropped)).toEqual([false, false]);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('location sharing is visible only to managers, supervisors and admins', () => {
    it('a coordinator\'s position reaches their manager, supervisors and admins — not peers or citizens', async () => {
      const [coordinator, intern, admin, peer, citizen, supervisor] = await Promise.all([
        as(ID.coordinator),
        as(ID.intern),
        as(ID.admin),
        as(ID.otherCoordinator),
        as(ID.citizen),
        as(ID.supervisor),
      ]);
      await settle();

      const wanted = [intern, admin, supervisor].map((s) => nextEvent<{ userId: string; lat: number; lng: number }>(s, 'location:update'));
      const unwanted = [peer, citizen].map((s) => arrives(s, 'location:update'));

      const ack = await coordinator.emitWithAck('location:update', { lat: 12.97, lng: 77.59, accuracy: 10 });

      expect(ack).toEqual({ status: 'ok' });
      for (const payload of await Promise.all(wanted)) {
        expect(payload).toMatchObject({ userId: ID.coordinator, lat: 12.97, lng: 77.59 });
      }
      expect(await Promise.all(unwanted)).toEqual([false, false]);
    });

    it('rejects an invalid position without relaying anything', async () => {
      const [coordinator, intern] = await Promise.all([as(ID.otherCoordinator), as(ID.intern)]);
      await settle();

      const leaked = arrives(intern, 'location:update');
      const ack = await coordinator.emitWithAck('location:update', { lat: 500, lng: 0 });

      expect(ack).toEqual({ status: 'invalid' });
      expect(await leaked).toBe(false);
    });

    it('cannot spoof another user\'s identity in the payload', async () => {
      const [coordinator, admin] = await Promise.all([as(ID.coordinator), as(ID.admin)]);
      await settle();
      // Wait out the per-user broadcast throttle left over from the earlier test.
      await settle(2100);

      const seen = nextEvent<{ userId: string }>(admin, 'location:update');
      await coordinator.emitWithAck('location:update', { lat: 1, lng: 2, userId: ID.supervisor });

      expect((await seen).userId).toBe(ID.coordinator);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('call signalling', () => {
    it('relays a signal to the target only, with the caller\'s name taken from the server', async () => {
      const [caller, target, bystander] = await Promise.all([as(ID.coordinator), as(ID.intern), as(ID.citizen)]);
      await settle();

      const received = nextEvent<Record<string, unknown>>(target, 'call:signal');
      const leaked = arrives(bystander, 'call:signal');

      const ack = await caller.emitWithAck('call:signal', {
        targetUserId: ID.intern,
        signal: { type: 'offer', sdp: 'v=0' },
        isVideo: true,
        callerName: 'The CEO',
      });

      expect(ack).toEqual({ status: 'ok' });
      expect(await received).toEqual({
        fromUserId: ID.coordinator,
        callerName: 'Cora Coordinator',
        isVideo: true,
        signal: { type: 'offer', sdp: 'v=0' },
      });
      expect(await leaked).toBe(false);
    });

    it('says so when the person called has no tab open', async () => {
      const caller = await as(ID.supervisor);
      await settle();
      const ack = await caller.emitWithAck('call:signal', {
        targetUserId: '77777777-7777-4777-8777-777777777777',
        signal: { type: 'offer', sdp: 'v=0' },
      });
      expect(ack).toEqual({ status: 'forbidden' }); // unknown account

      prisma.user.findUnique.mockResolvedValueOnce(profile('78787878-7878-4878-8878-787878787878', 'Away', [Role.STAFF]));
      const away = await caller.emitWithAck('call:signal', {
        targetUserId: '78787878-7878-4878-8878-787878787878',
        signal: { type: 'offer', sdp: 'v=0' },
      });
      expect(away).toEqual({ status: 'unavailable' });
    });

    it('a call answered in one tab stops ringing in the other', async () => {
      const [caller, tab1, tab2] = await Promise.all([as(ID.supervisor), as(ID.intern), as(ID.intern)]);
      await settle();
      const callId = '89898989-8989-4989-8989-898989898989';

      const ringing = [tab1, tab2].map((s) => nextEvent<{ callId: string }>(s, 'call:signal'));
      await caller.emitWithAck('call:signal', { targetUserId: ID.intern, callId, signal: { type: 'offer', sdp: 'v=0' } });
      expect((await Promise.all(ringing)).map((r) => r.callId)).toEqual([callId, callId]);

      const accepted = nextEvent(caller, 'call:accepted');
      const otherTab = nextEvent(tab2, 'call:handled');
      const sameTab = arrives(tab1, 'call:handled');
      const callerToo = arrives(caller, 'call:handled');
      await tab1.emitWithAck('call:accept', { callerId: ID.supervisor, callId });

      expect(await accepted).toEqual({ responderId: ID.intern, callId });
      expect(await otherTab).toEqual({ peerId: ID.supervisor, callId });
      expect(await sameTab).toBe(false);
      expect(await callerToo).toBe(false);
    });

    it('ignores a malformed signal', async () => {
      const [caller, target] = await Promise.all([as(ID.coordinator), as(ID.intern)]);
      await settle();

      const leaked = arrives(target, 'call:signal');
      const ack = await caller.emitWithAck('call:signal', { targetUserId: 'not-a-uuid', signal: { type: 'offer' } });

      expect(ack).toEqual({ status: 'invalid' });
      expect(await leaked).toBe(false);
    });
  });
});
