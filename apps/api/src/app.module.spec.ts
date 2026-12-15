import { describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';
import { AuthorizationService } from './auth/authorization.service';
import { CallsService } from './calls/calls.service';
import { SupabaseAdminService } from './common/supabase-admin.service';
import { EscalationService } from './escalation/escalation.service';
import { IssuesService } from './issues/issues.service';
import { NotificationsService } from './notifications/notifications.service';
import { PrismaService } from './prisma/prisma.service';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { AttachmentUrlService } from './storage/attachment-url.service';
import { UsersService } from './users/users.service';

/**
 * Dependency-injection smoke test.
 *
 * A wiring mistake (missing import, circular dependency, a constructor
 * parameter nobody provides) makes Nest throw during bootstrap and the process
 * exits with status 1 — exactly the failure a deploy platform reports as
 * "Exited with status 1". Compiling the real AppModule here turns that into a
 * failing unit test instead of a failed deploy.
 *
 * PrismaService is replaced by a stub so nothing connects to a database, and
 * the module is only compiled (not initialised), so no cron job, socket server
 * or HTTP listener starts.
 */
describe('AppModule wiring', () => {
  it('compiles with every provider resolvable', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ $queryRaw: () => Promise.resolve([]) })
      .compile();

    for (const token of [
      AuthService,
      AuthorizationService,
      IssuesService,
      UsersService,
      CallsService,
      NotificationsService,
      EscalationService,
      RealtimeGateway,
      SupabaseAdminService,
      AttachmentUrlService,
    ]) {
      expect(moduleRef.get(token, { strict: false }), String((token as { name: string }).name)).toBeDefined();
    }

    await moduleRef.close();
  });
});
