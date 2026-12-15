import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthorizationService } from './authorization.service';

/**
 * Identity is delegated entirely to Supabase Auth (see SupabaseAdminService and
 * JwtAuthGuard). The former Passport/JwtModule wiring verified nothing and fell
 * back to a hard-coded secret, so it has been removed.
 */
@Module({
  providers: [AuthService, AuthorizationService],
  controllers: [AuthController],
  exports: [AuthorizationService],
})
export class AuthModule {}
