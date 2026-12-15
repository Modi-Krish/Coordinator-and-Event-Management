import { Module } from '@nestjs/common';
import { AttachmentUrlService } from './attachment-url.service';
import { FilesController } from './files.controller';
import { LocalStorageService } from './local-storage.service';
import { STORAGE_SERVICE } from './storage.interface';

@Module({
  controllers: [FilesController],
  providers: [
    {
      provide: STORAGE_SERVICE,
      useClass: LocalStorageService, // swap for an S3/R2 adapter behind IStorageService when moving off local disk
    },
    AttachmentUrlService,
  ],
  exports: [STORAGE_SERVICE, AttachmentUrlService],
})
export class StorageModule {}
