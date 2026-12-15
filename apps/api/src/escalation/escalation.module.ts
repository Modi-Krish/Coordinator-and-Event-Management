import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { StorageModule } from '../storage/storage.module';
import { EscalationService } from './escalation.service';

@Module({
  imports: [NotificationsModule, RealtimeModule, StorageModule],
  providers: [EscalationService],
})
export class EscalationModule {}
