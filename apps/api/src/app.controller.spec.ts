import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaService } from './prisma/prisma.service';

describe('AppController', () => {
  let appController: AppController;
  const prisma = { $queryRaw: vi.fn() };

  beforeEach(async () => {
    prisma.$queryRaw.mockReset().mockResolvedValue([{ '?column?': 1 }]);

    const app: TestingModule = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }])],
      controllers: [AppController],
      providers: [AppService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('health', () => {
    it('liveness never touches the database', () => {
      const result = appController.health();
      expect(result.status).toBe('ok');
      expect(typeof result.uptime).toBe('number');
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('readiness reports ready when the database answers', async () => {
      await expect(appController.ready()).resolves.toEqual({ status: 'ready' });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('readiness returns 503 (not a crash) when the database is down', async () => {
      prisma.$queryRaw.mockRejectedValue(new Error('connection refused'));
      await expect(appController.ready()).rejects.toThrow(ServiceUnavailableException);
    });
  });
});
