import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getUploadUrlSecret, getUploadUrlTtlSeconds } from '../common/env';

const LOCAL_PREFIX = '/uploads/';

/**
 * Attachments are no longer served from a public static directory. Every
 * attachment URL handed to a client is a short-lived HMAC-signed link:
 *
 *   /uploads/issues/<issueId>/<file>?exp=<unix seconds>&sig=<hex>
 *
 * Links are only minted for issues the requesting user may see (the issue
 * visibility check happens before presentation), so possession of a fresh link
 * is the capability. `<img>`/`<video>` tags cannot send an Authorization
 * header, which is why a signed link is used instead of a bearer token.
 */
@Injectable()
export class AttachmentUrlService {
  /** `fileUrl` is the value stored in the DB, e.g. `/uploads/issues/<id>/<file>`. */
  sign(fileUrl: string, nowMs: number = Date.now()): string {
    if (!fileUrl.startsWith(LOCAL_PREFIX)) return fileUrl; // external storage: already a full URL
    const relative = fileUrl.slice(LOCAL_PREFIX.length);
    const exp = Math.floor(nowMs / 1000) + getUploadUrlTtlSeconds();
    return `${fileUrl}?exp=${exp}&sig=${this.signature(relative, exp)}`;
  }

  /** `relative` is the path under the upload root, e.g. `issues/<id>/<file>`. */
  verify(
    relative: string,
    exp: string | undefined,
    sig: string | undefined,
    nowMs: number = Date.now(),
  ): boolean {
    if (!exp || !sig || !/^\d{1,12}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
    const expSeconds = Number(exp);
    if (expSeconds * 1000 < nowMs) return false;
    const expected = Buffer.from(this.signature(relative, expSeconds), 'hex');
    const provided = Buffer.from(sig, 'hex');
    return expected.length === provided.length && timingSafeEqual(expected, provided);
  }

  private signature(relative: string, exp: number): string {
    return createHmac('sha256', getUploadUrlSecret())
      .update(`upload:v1:${relative}:${exp}`)
      .digest('hex');
  }
}
