import { Controller, Get, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AppService } from './app.service.js';
import { AppThrottlerGuard } from './common/app-throttler.guard';
import { PrismaService } from './prisma/prisma.service';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /** Liveness: no dependencies, so the platform never restarts us for a DB blip. */
  @Get('health')
  health() {
    return { status: 'ok', uptime: Math.round(process.uptime()) };
  }

  /** Readiness: confirms the database answers. Rate-limited because it is public. */
  @Get('health/ready')
  @UseGuards(AppThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    }
    return { status: 'ready' };
  }
}
