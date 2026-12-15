import { Global, Module } from '@nestjs/common';
import { SupabaseAdminService } from './supabase-admin.service';

/** Cross-cutting providers every feature module may inject. */
@Global()
@Module({
  providers: [SupabaseAdminService],
  exports: [SupabaseAdminService],
})
export class CommonModule {}
