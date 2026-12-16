import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Role } from '@prisma/client';
import { io, type Socket } from 'socket.io-client';
import { AuthorizationService } from '../auth/authorization.service';
import { SupabaseAdminService } from '../common/supabase-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { MAX_RADIO_PACKET_BYTES, parseRadioAudio, parseRadioFrequency } from './payloads';
import { MAX_SILENCE_MS, MAX_TALK_MS, RadioGateway } from './radio.gateway';
import { RealtimeGateway } from './realtime.gateway';

const PEOPLE: Record<string, { name: string; roles: Role[] }> = {
  cara: { name: 'Cara', roles: [Role.STAFF] },
  carl: { name: 'Carl', roles: [Role.STAFF] },
  susan: { name: 'Susan', roles: [Role.SUPERVISOR] },
  adam: { name: 'Adam', roles: [Role.ADMIN] },
  alice: { name: 'Alice', roles: [Role.CITIZEN] },
};
const packet = (n: number, size = 484) => Buffer.alloc(size, n);

describe('radio payloads', () => {
  it('accepts frequencies from 88.0 to 108.0 in steps of 0.1', () => {
    expect([88, 100.1, 101.3, 108].map((frequency) => parseRadioFrequency({ frequency }))).toEqual([88, 100.1, 101.3, 108]);
    // 0.1 + 0.2 style rounding must not create a second channel
    expect(parseRadioFrequency({ frequency: 100 + 0.1 + 0.2 })).toBe(100.3);
  });

  it.each([87.9, 108.1, 100.15, Number.NaN, Infinity, '100', null, undefined])('refuses %s', (frequency) => {
    expect(parseRadioFrequency({ frequency })).toBeNull();
  });

  it('accepts only small binary packets as sound', () => {
    expect(parseRadioAudio(packet(1))).toEqual(packet(1));
    for (const bad of ['text', { a: 1 }, null, Buffer.alloc(4), Buffer.alloc(MAX_RADIO_PACKET_BYTES + 1)]) {
      expect(parseRadioAudio(bad)).toBeNull();
    }
  });
});

describe('RadioGateway over a real Socket.IO connection', () => {
  let app: INestApplication;
  let url: string;
  let open: Socket[] = [];

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WEB_ORIGIN = 'https://app.example.com';
    const moduleRef = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        RadioGateway,
        {
          provide: PrismaService,
          useValue: {
            user: {
              findUnique: async ({ where }: any) => ({ id: where.id, designations: [], isActive: true, ...PEOPLE[where.id] }),
            },
            userRelationship: { findMany: async () => [] },
          },
        },
        { provide: SupabaseAdminService, useValue: { verifyAccessToken: async (id: string) => ({ id, email: null }) } },
        { provide: AuthorizationService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  });

  const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

  afterEach(async () => {
    open.forEach((s) => s.close());
    open = [];
    await settle();
  });
  afterAll(() => app.close());

  /** A connected person that remembers everything the radio sent. */
  async function person(id: string) {
    const socket = io(url, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token: id } });
    open.push(socket);
    const heard: number[] = [];
    const states: any[] = [];
    const events: string[] = [];
    socket.on('radio:audio', (data: Buffer) => heard.push(data[0]));
    socket.on('radio:state', (state) => states.push(state));
    socket.on('radio:replaced', () => events.push('replaced'));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    const send = (event: string, body: unknown = {}) => socket.emitWithAck(event, body);
    return { socket, heard, states, events, send, tune: (frequency: number) => send('radio:join', { frequency }) };
  }

  it('everybody on the frequency hears the speaker, in order; nobody else does', async () => {
    const [cara, carl, susan, adam] = await Promise.all(['cara', 'carl', 'susan', 'adam'].map(person));
    await cara.tune(100.1);
    await carl.tune(100.1);
    expect(await susan.tune(100.1)).toEqual({
      status: 'ok',
      frequency: 100.1,
      listeners: [{ id: 'cara', name: 'Cara' }, { id: 'carl', name: 'Carl' }, { id: 'susan', name: 'Susan' }],
      speaker: null,
    });
    await adam.tune(100.2);

    expect(await cara.send('radio:talk')).toEqual({ status: 'ok' });
    for (let i = 1; i <= 50; i += 1) cara.socket.emit('radio:audio', packet(i));
    await cara.send('radio:release');
    await settle();

    const all = Array.from({ length: 50 }, (_, i) => i + 1);
    expect(carl.heard).toEqual(all);
    expect(susan.heard).toEqual(all);
    expect(cara.heard).toEqual([]); // no echo of one's own voice
    expect(adam.heard).toEqual([]);
    expect(carl.states.map((s) => s.speaker?.name ?? null)).toEqual([null, 'Cara', null]);
  });

  it('only one person talks at a time', async () => {
    const [cara, carl, susan] = await Promise.all(['cara', 'carl', 'susan'].map(person));
    for (const p of [cara, carl, susan]) await p.tune(99);

    const answers = await Promise.all([cara.send('radio:talk'), carl.send('radio:talk')]);
    expect(answers).toEqual([{ status: 'ok' }, { status: 'busy', speaker: { id: 'cara', name: 'Cara' } }]);
    carl.socket.emit('radio:audio', packet(7)); // not his turn
    await carl.send('radio:release'); // nor can he end hers
    cara.socket.emit('radio:audio', packet(1));
    await cara.send('radio:release');
    cara.socket.emit('radio:audio', packet(2)); // too late

    expect(await carl.send('radio:talk')).toEqual({ status: 'ok' });
    await settle();
    expect(susan.heard).toEqual([1]);
  });

  it('citizens can neither listen nor see what is in use', async () => {
    const [alice, cara] = await Promise.all(['alice', 'cara'].map(person));
    await cara.tune(100);
    expect(await alice.tune(100)).toEqual({ status: 'forbidden' });
    expect(await alice.send('radio:active')).toEqual({ status: 'forbidden' });
    expect(await alice.send('radio:talk')).toEqual({ status: 'not_tuned' });
    await cara.send('radio:talk');
    cara.socket.emit('radio:audio', packet(1));
    await settle();
    expect(alice.heard).toEqual([]);
  });

  it('retuning, leaving and disconnecting free the frequency and are announced', async () => {
    const [cara, carl, susan] = await Promise.all(['cara', 'carl', 'susan'].map(person));
    for (const p of [cara, carl, susan]) await p.tune(100);
    expect((await susan.send('radio:active')).channels).toEqual([{ frequency: 100, listeners: 3 }]);

    await cara.send('radio:talk');
    await cara.tune(101);
    await settle();
    expect(susan.states.at(-1)).toEqual({
      frequency: 100,
      listeners: [{ id: 'carl', name: 'Carl' }, { id: 'susan', name: 'Susan' }],
      speaker: null,
    });
    expect((await susan.send('radio:active')).channels).toEqual([
      { frequency: 100, listeners: 2 },
      { frequency: 101, listeners: 1 },
    ]);

    await carl.send('radio:talk');
    carl.socket.close();
    await cara.send('radio:leave');
    await settle();
    expect(susan.states.at(-1)).toMatchObject({ listeners: [{ id: 'susan' }], speaker: null });
    expect((await susan.send('radio:active')).channels).toEqual([{ frequency: 100, listeners: 1 }]);
  });

  it('a second tab takes the radio over from the first', async () => {
    const [tab1, tab2, carl] = await Promise.all(['cara', 'cara', 'carl'].map(person));
    await carl.tune(100);
    await tab1.tune(100);
    const answer = await tab2.tune(100);
    expect(answer.listeners.map((l: any) => l.id)).toEqual(['carl', 'cara']);
    await carl.send('radio:talk');
    carl.socket.emit('radio:audio', packet(1));
    await settle();
    expect([tab1.events, tab1.heard, tab2.events, tab2.heard]).toEqual([['replaced'], [], [], [1]]);
  });

  it('refuses a wrong frequency and stays tuned in', async () => {
    const cara = await person('cara');
    await cara.tune(100);
    expect(await cara.tune(50)).toEqual({ status: 'invalid' });
    expect(await cara.send('radio:talk')).toEqual({ status: 'ok' });
  });

  it('passes on no more sound than one voice can need', async () => {
    const [cara, carl] = await Promise.all(['cara', 'carl'].map(person));
    await cara.tune(100);
    await carl.tune(100);
    await cara.send('radio:talk');
    for (let i = 0; i < 400; i += 1) cara.socket.emit('radio:audio', packet(1));
    await settle(150);
    expect(carl.heard).toHaveLength(150);
  });
});

describe('RadioGateway time limits', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function setUp() {
    const gateway = new RadioGateway();
    const sent: unknown[][] = [];
    const to = (target: string) => ({ emit: (...args: unknown[]) => sent.push([target, ...args]) });
    gateway.server = { to, sockets: { sockets: new Map() } } as any;
    const client = {
      id: 'socket-1', data: { user: { sub: 'cara', name: 'Cara', roles: [Role.STAFF], designations: [] } },
      join: vi.fn(), leave: vi.fn(), to,
    } as any;
    gateway.handleJoin(client, { frequency: 100 });
    gateway.handleTalk(client);
    sent.length = 0;
    return { gateway, client, sent };
  }
  const quiet = ['radio:100.0', 'radio:state', { frequency: 100, listeners: [{ id: 'cara', name: 'Cara' }], speaker: null }];

  it('a speaker who sends no sound loses the frequency', () => {
    const { sent } = setUp();
    vi.advanceTimersByTime(MAX_SILENCE_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([['socket-1', 'radio:cut_off', { reason: 'no_sound' }], quiet]);
    vi.advanceTimersByTime(MAX_TALK_MS);
    expect(sent).toHaveLength(2);
  });

  it('a transmission ends after a minute even while sound arrives', () => {
    const { gateway, client, sent } = setUp();
    for (let ms = 0; ms < MAX_TALK_MS; ms += 60) {
      gateway.handleAudio(client, packet(1));
      vi.advanceTimersByTime(60);
    }
    expect(sent.filter(([, event]) => event !== 'radio:audio')).toEqual([
      ['socket-1', 'radio:cut_off', { reason: 'time_limit' }], quiet,
    ]);
    expect(gateway.handleTalk(client)).toEqual({ status: 'ok' });
  });

  it('turning the dial endlessly is limited', () => {
    const { gateway, client } = setUp();
    const answers = Array.from({ length: 60 }, (_, i) => gateway.handleJoin(client, { frequency: 88 + (i % 20) }).status);
    expect(answers.slice(0, 39).every((s) => s === 'ok')).toBe(true);
    expect(answers.at(-1)).toBe('rate_limited');
    vi.advanceTimersByTime(11_000);
    expect(gateway.handleJoin(client, { frequency: 100 }).status).toBe('ok');
  });
});
