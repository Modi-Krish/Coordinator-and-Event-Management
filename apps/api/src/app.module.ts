import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module';
import { CallsModule } from './calls/calls.module';
import { CommonModule } from './common/common.module';
import { EscalationModule } from './escalation/escalation.module';
import { IssuesModule } from './issues/issues.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PrismaModule } from './prisma/prisma.module';
import { RealtimeModule } from './realtime/realtime.module';
import { StorageModule } from './storage/storage.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    // Default budget per client (per user once authenticated, else per IP).
    // Controllers opt in with AppThrottlerGuard; routes tighten it with @Throttle.
    // In-memory store: per instance. Use a Redis store before running >1 instance.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    CommonModule,
    PrismaModule,
    AuthModule,
    IssuesModule,
    RealtimeModule,
    NotificationsModule,
    EscalationModule,
    CallsModule,
    UsersModule,
    StorageModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
