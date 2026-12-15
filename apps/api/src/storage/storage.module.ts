import { Module } from '@nestjs/common';
import { AttachmentUrlService } from './attachment-url.service';
import { FilesController } from './files.controller';
import { LocalStorageService } from './local-storage.service';
import { RoutingStorageService } from './routing-storage.service';
import { STORAGE_SERVICE } from './storage.interface';
import { SupabaseStorageService } from './supabase-storage.service';

@Module({
  controllers: [FilesController],
  providers: [
    LocalStorageService,
    SupabaseStorageService,
    {
      provide: STORAGE_SERVICE,
      useClass: RoutingStorageService,
    },
    AttachmentUrlService,
  ],
  exports: [STORAGE_SERVICE, AttachmentUrlService],
})
export class StorageModule {}
