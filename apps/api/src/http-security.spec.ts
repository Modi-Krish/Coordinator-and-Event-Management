import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import request from 'supertest';
import { AppController } from './app.controller';
import { configureApp } from './app.config';
import { AppService } from './app.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { CallsController } from './calls/calls.controller';
import { CallsService } from './calls/calls.service';
import { SupabaseAdminService } from './common/supabase-admin.service';
import { IssuesController } from './issues/issues.controller';
import { IssuesService } from './issues/issues.service';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { PrismaService } from './prisma/prisma.service';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';

const ID = {
  citizen: '11111111-1111-4111-8111-111111111111',
  staff: '22222222-2222-4222-8222-222222222222',
  supervisor: '33333333-3333-4333-8333-333333333333',
  admin: '44444444-4444-4444-8444-444444444444',
  inactive: '55555555-5555-4555-8555-555555555555',
  ghost: '66666666-6666-4666-8666-666666666666',
  other: '77777777-7777-4777-8777-777777777777',
};

const PROFILES: Record<string, Record<string, unknown>> = {
  [ID.citizen]: { id: ID.citizen, email: 'c@example.com', name: 'Citizen', roles: [Role.CITIZEN], designations: ['STUDENT'], isActive: true },
  [ID.staff]: { id: ID.staff, email: 's@example.com', name: 'Staff', roles: [Role.STAFF], designations: ['COORDINATOR'], isActive: true },
  [ID.supervisor]: { id: ID.supervisor, email: 'v@example.com', name: 'Super', roles: [Role.SUPERVISOR], designations: [], isActive: true },
  [ID.admin]: { id: ID.admin, email: 'a@example.com', name: 'Admin', roles: [Role.ADMIN], designations: [], isActive: true },
  [ID.inactive]: { id: ID.inactive, email: 'x@example.com', name: 'Gone', roles: [Role.STAFF], designations: [], isActive: false },
};

const as = (id: string) => ({ Authorization: `Bearer good:${id}` });

describe('HTTP layer: authentication, authorization, validation, CORS, rate limits', () => {
  let app: NestExpressApplication;
  const issues = {
    reportIssue: vi.fn(),
    createTask: vi.fn(),
    getIssues: vi.fn(),
    getIssueById: vi.fn(),
    updateIssueStatus: vi.fn(),
    assignIssue: vi.fn(),
    updateIssuePriority: vi.fn(),
    uploadAttachment: vi.fn(),
    deleteIssue: vi.fn(),
    getDashboardStats: vi.fn(),
    getIssueHistory: vi.fn(),
  };
  const users = { createUser: vi.fn(), updateRolesAndDesignations: vi.fn(), getMyTeam: vi.fn(), setLocationSharing: vi.fn() };
  const notifications = { getUserNotifications: vi.fn(), markAsRead: vi.fn() };
  const calls = { initiateCall: vi.fn(), updateCallStatus: vi.fn(), getCallHistory: vi.fn(), getContacts: vi.fn() };
  const auth = { login: vi.fn(), register: vi.fn() };
  const prisma = {
    user: { findUnique: vi.fn(async ({ where }: any) => PROFILES[where.id] ?? null) },
    $queryRaw: vi.fn().mockResolvedValue([]),
  };
  const supabase = {
    verifyAccessToken: vi.fn(async (token: string) => {
      if (token.startsWith('good:')) return { id: token.slice(5) };
      throw new UnauthorizedException('Invalid or expired token');
    }),
  };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.WEB_ORIGIN = 'https://app.example.com';

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 1000 }])],
      controllers: [AppController, AuthController, IssuesController, UsersController, NotificationsController, CallsController],
      providers: [
        AppService,
        { provide: IssuesService, useValue: issues },
        { provide: UsersService, useValue: users },
        { provide: NotificationsService, useValue: notifications },
        { provide: CallsService, useValue: calls },
        { provide: AuthService, useValue: auth },
        { provide: PrismaService, useValue: prisma },
        { provide: SupabaseAdminService, useValue: supabase },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app); // exactly what main.ts runs in production
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    for (const group of [issues, users, notifications, calls, auth]) {
      for (const fn of Object.values(group)) (fn as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue({ ok: true });
    }
  });

  const server = () => app.getHttpServer();

  // ───────────────────────────────────────────────────────────────────────
  describe('authentication', () => {
    it.each([
      ['GET', '/issues'],
      ['GET', '/issues/stats/dashboard'],
      ['GET', `/issues/${ID.citizen}`],
      ['PATCH', `/issues/${ID.citizen}/status`],
      ['GET', '/users/team'],
      ['GET', '/users/locations'],
      ['GET', '/notifications'],
      ['GET', '/calls'],
      ['GET', '/calls/contacts'],
    ])('%s %s without a token → 401', async (method, url) => {
      const res = await request(server())[method.toLowerCase() as 'get'](url);
      expect(res.status).toBe(401);
    });

    it('401 for a token Supabase rejects, and the service is never reached', async () => {
      const res = await request(server()).get('/issues').set('Authorization', 'Bearer forged');
      expect(res.status).toBe(401);
      expect(issues.getIssues).not.toHaveBeenCalled();
    });

    it('401 for a valid identity with no profile row', async () => {
      const res = await request(server()).get('/issues').set(as(ID.ghost));
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('User profile not found');
    });

    it('401 for a deactivated account even though its token is still valid', async () => {
      const res = await request(server()).get('/issues').set(as(ID.inactive));
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('Account is deactivated');
    });

    it('rejects a malformed Authorization header', async () => {
      for (const header of ['good:' + ID.staff, 'Basic abc', 'Bearer', 'Bearer  ']) {
        const res = await request(server()).get('/issues').set('Authorization', header);
        expect(res.status).toBe(401);
      }
    });

    it('lets a valid user through and hands the service a trusted AuthUser built from the DB, not the client', async () => {
      await request(server()).get('/issues').set(as(ID.staff)).expect(200);
      expect(issues.getIssues).toHaveBeenCalledWith(
        expect.objectContaining({ userId: ID.staff, roles: [Role.STAFF], designations: ['COORDINATOR'] }),
        expect.anything(),
      );
    });

    it('public routes stay public', async () => {
      await request(server()).get('/health').expect(200);
      await request(server()).get('/').expect(200).expect('Hello World!');
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('authorization (role gates)', () => {
    it('a citizen cannot create tasks', async () => {
      await request(server()).post('/issues/tasks').set(as(ID.citizen)).send({ title: 'x' }).expect(403);
      expect(issues.createTask).not.toHaveBeenCalled();
    });

    it('a citizen cannot assign or re-prioritise', async () => {
      await request(server()).patch(`/issues/${ID.other}/assign`).set(as(ID.citizen)).send({ assigneeId: ID.staff }).expect(403);
      await request(server()).patch(`/issues/${ID.other}/priority`).set(as(ID.citizen)).send({ priority: 'HIGH' }).expect(403);
    });

    it('POST /users: staff and citizens get 403, supervisors and admins get through', async () => {
      const body = { email: 'new@example.com', name: 'New' };
      await request(server()).post('/users').set(as(ID.staff)).send(body).expect(403);
      await request(server()).post('/users').set(as(ID.citizen)).send(body).expect(403);
      expect(users.createUser).not.toHaveBeenCalled();

      await request(server()).post('/users').set(as(ID.supervisor)).send(body).expect(201);
      await request(server()).post('/users').set(as(ID.admin)).send(body).expect(201);
      expect(users.createUser).toHaveBeenCalledTimes(2);
    });

    it('PATCH /users/:id/roles is admin-only', async () => {
      const body = { roles: ['STAFF'] };
      await request(server()).patch(`/users/${ID.other}/roles`).set(as(ID.supervisor)).send(body).expect(403);
      await request(server()).patch(`/users/${ID.other}/roles`).set(as(ID.staff)).send(body).expect(403);
      await request(server()).patch(`/users/${ID.other}/roles`).set(as(ID.admin)).send(body).expect(200);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('input validation: bad input is a 400, never a 500', () => {
    it('POST /issues without a title', async () => {
      const res = await request(server()).post('/issues').set(as(ID.citizen)).send({}).expect(400);
      expect(res.body.message).toEqual(expect.arrayContaining([expect.stringContaining('title')]));
      expect(issues.reportIssue).not.toHaveBeenCalled();
    });

    it('POST /issues with an invalid priority / coordinates', async () => {
      await request(server()).post('/issues').set(as(ID.citizen)).send({ title: 't', priority: 'URGENT' }).expect(400);
      await request(server()).post('/issues').set(as(ID.citizen)).send({ title: 't', locationLat: 999 }).expect(400);
    });

    it('PATCH status with an unknown status', async () => {
      await request(server()).patch(`/issues/${ID.other}/status`).set(as(ID.staff)).send({ status: 'FOO' }).expect(400);
      expect(issues.updateIssueStatus).not.toHaveBeenCalled();
    });

    it('a non-UUID id in the path', async () => {
      await request(server()).get('/issues/not-a-uuid').set(as(ID.staff)).expect(400);
      await request(server()).get('/issues/not-a-uuid/history').set(as(ID.staff)).expect(400);
      await request(server()).delete('/issues/1').set(as(ID.staff)).expect(400);
      await request(server()).patch('/notifications/abc/read').set(as(ID.staff)).expect(400);
      await request(server()).patch('/calls/abc/status').set(as(ID.staff)).send({ status: 'ENDED' }).expect(400);
    });

    it('GET /issues?type=foo', async () => {
      await request(server()).get('/issues?type=foo').set(as(ID.staff)).expect(400);
      await request(server()).get('/issues?type=TASK').set(as(ID.staff)).expect(200);
    });

    it('POST /calls/initiate with a bad recipient or call type', async () => {
      await request(server()).post('/calls/initiate').set(as(ID.staff)).send({ recipientId: 'bob', callType: 'AUDIO' }).expect(400);
      await request(server()).post('/calls/initiate').set(as(ID.staff)).send({ recipientId: ID.other, callType: 'TELEPATHY' }).expect(400);
    });

    it('POST /users with an invalid email or designation', async () => {
      await request(server()).post('/users').set(as(ID.admin)).send({ email: 'nope', name: 'x' }).expect(400);
      await request(server()).post('/users').set(as(ID.admin)).send({ email: 'a@b.co', name: 'x', designations: ['KING'] }).expect(400);
    });

    it('auth endpoints validate too, and never echo the password', async () => {
      const res = await request(server()).post('/auth/register').send({ email: 'bad', password: 'hunter2-hunter2', name: 'A' }).expect(400);
      expect(JSON.stringify(res.body)).not.toContain('hunter2');
      await request(server()).post('/auth/login').send({ email: 'a@b.co' }).expect(400);
      expect(auth.login).not.toHaveBeenCalled();
    });

    it('strips unknown / dangerous properties before they reach the service', async () => {
      await request(server())
        .post('/issues')
        .set(as(ID.citizen))
        .send({ title: 'Pothole', type: 'TASK', restrictToRole: 'ADMIN', status: 'CLOSED', cityId: 'x', reportedById: ID.admin })
        .expect(201);

      const dto = issues.reportIssue.mock.calls[0][1];
      expect(dto).toMatchObject({ title: 'Pothole' });
      for (const key of ['type', 'restrictToRole', 'status', 'cityId', 'reportedById']) {
        expect(dto).not.toHaveProperty(key);
      }
    });

    it('registration cannot smuggle roles', async () => {
      await request(server())
        .post('/auth/register')
        .send({ email: 'new@example.com', password: 'longenough1', name: 'N', roles: ['ADMIN'], designations: ['MANAGER'] })
        .expect(201);
      expect(auth.register.mock.calls[0][0]).not.toHaveProperty('roles');
      expect(auth.register.mock.calls[0][0]).not.toHaveProperty('designations');
    });

    it('the web Team-page payload (blank strings, extra keys) is accepted', async () => {
      await request(server())
        .post('/users')
        .set(as(ID.admin))
        .send({ name: 'A', email: 'a@b.co', role: 'STAFF', departmentId: '', reportingManagerId: '' })
        .expect(201);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('uploads', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    it('rejects a declared non-media MIME type before buffering it (415)', async () => {
      const res = await request(server())
        .post(`/issues/${ID.other}/attachments`)
        .set(as(ID.staff))
        .attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'x.html', contentType: 'text/html' });
      expect(res.status).toBe(415);
      expect(issues.uploadAttachment).not.toHaveBeenCalled();
    });

    it('passes an allowed declared type on to the service (which re-checks the real content)', async () => {
      await request(server())
        .post(`/issues/${ID.other}/attachments`)
        .set(as(ID.staff))
        .attach('file', png, { filename: 'a.png', contentType: 'image/png' })
        .expect(201);
      const file = issues.uploadAttachment.mock.calls[0][2];
      expect(file.buffer.equals(png)).toBe(true);
    });

    it('requires authentication before reading the body at all', async () => {
      await request(server())
        .post(`/issues/${ID.other}/attachments`)
        .attach('file', png, { filename: 'a.png', contentType: 'image/png' })
        .expect(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('CORS and security headers', () => {
    it('allows the configured web origin', async () => {
      const res = await request(server()).get('/health').set('Origin', 'https://app.example.com');
      expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com');
    });

    it('does not grant CORS to any other origin (and never "*")', async () => {
      for (const origin of ['https://evil.example.com', 'https://app.example.com.evil.com', 'null']) {
        const res = await request(server()).get('/health').set('Origin', origin);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
      }
    });

    it('answers a preflight only for the allowed origin', async () => {
      const ok = await request(server())
        .options('/issues')
        .set('Origin', 'https://app.example.com')
        .set('Access-Control-Request-Method', 'POST');
      expect(ok.headers['access-control-allow-origin']).toBe('https://app.example.com');

      const bad = await request(server())
        .options('/issues')
        .set('Origin', 'https://evil.example.com')
        .set('Access-Control-Request-Method', 'POST');
      expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('sends helmet headers', async () => {
      const res = await request(server()).get('/health');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['strict-transport-security']).toBeDefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────
  describe('health', () => {
    beforeEach(() => {
      prisma.$queryRaw.mockReset().mockResolvedValue([]);
    });

    it('/health is dependency-free (a database outage must not make the platform restart us)', async () => {
      prisma.$queryRaw.mockRejectedValue(new Error('db down'));
      await request(server()).get('/health').expect(200);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('/health/ready reflects the database', async () => {
      await request(server()).get('/health/ready').expect(200);
      prisma.$queryRaw.mockRejectedValue(new Error('db down'));
      await request(server()).get('/health/ready').expect(503);
    });
  });
});

describe('rate limiting', () => {
  let app: NestExpressApplication;
  const auth = { login: vi.fn().mockResolvedValue({ ok: true }), register: vi.fn().mockResolvedValue({ ok: true }) };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }])],
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: auth }],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('login is limited to 10/min per client (credential stuffing), then 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(app.getHttpServer()).post('/auth/login').send({ email: 'a@b.co', password: 'x' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    expect(auth.login).toHaveBeenCalledTimes(10);
  });

  it('registration is limited much harder (5/min)', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: `u${i}@example.com`, password: 'longenough1', name: 'U' });
      statuses.push(res.status);
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
  });
});
