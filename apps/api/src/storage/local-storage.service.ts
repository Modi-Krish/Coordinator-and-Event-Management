import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getUploadDir } from '../common/env';
import { IStorageService } from './storage.interface';

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

@Injectable()
export class LocalStorageService implements IStorageService {
  private readonly uploadDir = path.resolve(getUploadDir());

  async uploadFile(file: Express.Multer.File, subPath: string): Promise<string> {
    const segments = subPath.split('/');
    if (segments.length === 0 || !segments.every((s) => SAFE_SEGMENT.test(s))) {
      throw new Error('Invalid storage path');
    }

    // Name is generated here; the client-supplied name is never used on disk.
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
    const filename = `${Date.now()}-${randomBytes(6).toString('hex')}${safeExt}`;

    const directory = path.join(this.uploadDir, ...segments);
    await fs.promises.mkdir(directory, { recursive: true });
    await fs.promises.writeFile(path.join(directory, filename), file.buffer, { flag: 'wx' });

    return `/uploads/${segments.join('/')}/${filename}`;
  }

  async deleteFile(fileUrl: string): Promise<void> {
    const relative = (fileUrl.split('?')[0] ?? '').replace(/^\/uploads\//, '');
    const target = path.resolve(this.uploadDir, relative);
    // Never delete outside the upload root, whatever the stored value says.
    if (!target.startsWith(this.uploadDir + path.sep)) return;
    await fs.promises.rm(target, { force: true });
  }
}
