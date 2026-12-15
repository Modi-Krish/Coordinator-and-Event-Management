import { Injectable } from '@nestjs/common';
import { getStorageDriver } from '../common/env';
import { LocalStorageService } from './local-storage.service';
import { IStorageService } from './storage.interface';
import { SupabaseStorageService } from './supabase-storage.service';

/**
 * Delegates to local disk in development/tests (or when UPLOAD_DIR is set)
 * and to Supabase Storage on ephemeral hosts like Render's free tier.
 */
@Injectable()
export class RoutingStorageService implements IStorageService {
  constructor(
    private readonly local: LocalStorageService,
    private readonly supabase: SupabaseStorageService,
  ) {}

  private active(): IStorageService {
    return getStorageDriver() === 'supabase' ? this.supabase : this.local;
  }

  uploadFile(file: Express.Multer.File, path: string): Promise<string> {
    return this.active().uploadFile(file, path);
  }

  deleteFile(fileUrl: string): Promise<void> {
    return this.active().deleteFile(fileUrl);
  }

  getSignedReadUrl(
    relativePath: string,
    expiresInSeconds: number,
    download = false,
  ): Promise<string | null> {
    if (getStorageDriver() === 'supabase') {
      return this.supabase.getSignedReadUrl(relativePath, expiresInSeconds, download);
    }
    return Promise.resolve(null);
  }
}
