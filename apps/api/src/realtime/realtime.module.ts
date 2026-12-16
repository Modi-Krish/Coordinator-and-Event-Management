import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RadioGateway } from './radio.gateway';
import { RealtimeGateway } from './realtime.gateway';

@Module({
  imports: [AuthModule],
  providers: [RealtimeGateway, RadioGateway],
  exports: [RealtimeGateway],
})
export class RealtimeModule {}
