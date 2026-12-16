import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { getStorageDriver, getSupabaseStorageBucket } from '../common/env';
import { SupabaseAdminService } from '../common/supabase-admin.service';
import { IStorageService } from './storage.interface';

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * Persistent attachment storage backed by a private Supabase Storage bucket.
 * Keeps the same `/uploads/issues/<issueId>/<filename>` DB value so
 * AttachmentUrlService continues signing short-lived links synchronously.
 */
@Injectable()
export class SupabaseStorageService implements IStorageService, OnApplicationBootstrap {
  private readonly logger = new Logger(SupabaseStorageService.name);

  constructor(private readonly supabase: SupabaseAdminService) {}

  /**
   * Says in the start-up log whether attachments can be stored, rather than at the
   * first failed upload. Never blocks or fails the start: everything else works
   * without it, and every upload checks again.
   */
  onApplicationBootstrap(): void {
    if (getStorageDriver() !== 'supabase') return;
    const bucket = getSupabaseStorageBucket();
    this.supabase.ensurePrivateBucket(bucket).then(
      () => this.logger.log(`Attachments are stored in the private Supabase bucket "${bucket}"`),
      () => this.logger.error(`Attachment storage is not available (bucket "${bucket}"); uploads will fail`),
    );
  }

  async uploadFile(file: Express.Multer.File, subPath: string): Promise<string> {
    const segments = subPath.split('/');
    if (segments.length === 0 || !segments.every((s) => SAFE_SEGMENT.test(s))) {
      throw new Error('Invalid storage path');
    }

    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
    const filename = `${Date.now()}-${randomBytes(6).toString('hex')}${safeExt}`;
    const objectPath = `${segments.join('/')}/${filename}`;

    await this.supabase.uploadToStorage(
      getSupabaseStorageBucket(),
      objectPath,
      file.buffer,
      file.mimetype || 'application/octet-stream',
    );

    return `/uploads/${objectPath}`;
  }

  async deleteFile(fileUrl: string): Promise<void> {
    const relative = (fileUrl.split('?')[0] ?? '').replace(/^\/uploads\//, '');
    if (!relative || relative.includes('..') || !relative.startsWith('issues/')) return;
    await this.supabase.deleteFromStorage(getSupabaseStorageBucket(), relative);
  }

  async getSignedReadUrl(
    relativePath: string,
    expiresInSeconds: number,
    download = false,
  ): Promise<string | null> {
    if (!relativePath || relativePath.includes('..')) return null;
    return this.supabase.createSignedStorageUrl(
      getSupabaseStorageBucket(),
      relativePath,
      expiresInSeconds,
      download,
    );
  }
}
