import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import * as path from 'node:path';
import { getStorageDriver, getUploadDir } from '../common/env';
import { AttachmentUrlService } from './attachment-url.service';
import { STORAGE_SERVICE, type IStorageService } from './storage.interface';
import { INLINE_CONTENT_TYPES } from './upload-validation';

const SAFE_FILENAME = /^[A-Za-z0-9._-]{1,200}$/;
const CLOUD_URL_TTL_SECONDS = 300;

/**
 * Serves uploaded issue attachments. Replaces the old public static
 * `/uploads/` mount: a request is only honoured with a valid, unexpired
 * signature minted when an authorised user fetched the issue.
 */
@Controller('uploads')
export class FilesController {
  constructor(
    private readonly urls: AttachmentUrlService,
    @Optional() @Inject(STORAGE_SERVICE) private readonly storage?: IStorageService,
  ) {}

  @Get('issues/:issueId/:filename')
  serve(
    @Param('issueId', ParseUUIDPipe) issueId: string,
    @Param('filename') filename: string,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
    @Res() res: Response,
  ): Promise<void> | void {
    if (!SAFE_FILENAME.test(filename) || filename.startsWith('.')) {
      throw new NotFoundException();
    }
    if (!this.urls.verify(`issues/${issueId}/${filename}`, exp, sig)) {
      throw new ForbiddenException('This link is invalid or has expired');
    }

    const ext = path.extname(filename).slice(1).toLowerCase();
    const inlineType = INLINE_CONTENT_TYPES[ext];

    if (getStorageDriver() === 'supabase' && this.storage?.getSignedReadUrl) {
      return this.serveFromCloudOrDisk(issueId, filename, inlineType, res);
    }

    this.sendLocalFile(issueId, filename, inlineType, res);
  }

  private async serveFromCloudOrDisk(
    issueId: string,
    filename: string,
    inlineType: string | undefined,
    res: Response,
  ): Promise<void> {
    const signedUrl = await this.storage?.getSignedReadUrl?.(
      `issues/${issueId}/${filename}`,
      CLOUD_URL_TTL_SECONDS,
      !inlineType,
    );
    if (signedUrl) {
      res.setHeader('Cache-Control', 'private, no-store');
      res.redirect(302, signedUrl);
      return;
    }
    this.sendLocalFile(issueId, filename, inlineType, res);
  }

  private sendLocalFile(
    issueId: string,
    filename: string,
    inlineType: string | undefined,
    res: Response,
  ): void {
    const base = path.resolve(getUploadDir(), 'issues', issueId);
    const absolute = path.resolve(base, filename);
    if (!absolute.startsWith(base + path.sep)) {
      throw new NotFoundException();
    }

    res.setHeader('Content-Type', inlineType ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (!inlineType) {
      // Anything we would not have accepted today (legacy .html/.svg/.pdf…) is
      // forced to download and can never execute in our origin.
      res.setHeader('Content-Disposition', 'attachment');
    }

    // sendFile gives us Range requests (needed for video seeking / Safari).
    res.sendFile(absolute, { dotfiles: 'deny', cacheControl: false }, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ statusCode: 404, message: 'Not Found' });
      }
    });
  }
}
