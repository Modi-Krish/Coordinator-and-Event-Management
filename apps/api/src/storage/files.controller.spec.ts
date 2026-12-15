import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AttachmentUrlService } from './attachment-url.service';
import { FilesController } from './files.controller';

const ISSUE_ID = '11111111-1111-4111-8111-111111111111';
const FILENAME = '1700000000000-abcdef.jpg';

let uploadDir: string;
const saved = { ...process.env };

beforeAll(() => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtcims-uploads-'));
  fs.mkdirSync(path.join(uploadDir, 'issues', ISSUE_ID), { recursive: true });
  fs.writeFileSync(path.join(uploadDir, 'issues', ISSUE_ID, FILENAME), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  fs.writeFileSync(path.join(uploadDir, 'issues', ISSUE_ID, 'legacy-page.html'), '<script>alert(1)</script>');
  fs.writeFileSync(path.join(uploadDir, 'secret.txt'), 'top secret');
});

afterAll(() => {
  fs.rmSync(uploadDir, { recursive: true, force: true });
  process.env = { ...saved };
});

beforeEach(() => {
  process.env.UPLOAD_DIR = uploadDir;
  process.env.UPLOAD_URL_SECRET = 'u'.repeat(48);
  process.env.NODE_ENV = 'test';
});

function fakeResponse() {
  const headers: Record<string, string> = {};
  const res: any = {
    headersSent: false,
    setHeader: vi.fn((k: string, v: string) => {
      headers[k.toLowerCase()] = v;
    }),
    sendFile: vi.fn((_abs: string, _opts: unknown, cb?: (err?: Error) => void) => cb?.()),
    redirect: vi.fn(),
    status: vi.fn(() => res),
    json: vi.fn(),
  };
  return { res, headers };
}

function signedQuery(urls: AttachmentUrlService, file: string, issue = ISSUE_ID) {
  const signed = urls.sign(`/uploads/issues/${issue}/${file}`);
  const q = new URL(signed, 'http://x').searchParams;
  return { exp: q.get('exp')!, sig: q.get('sig')! };
}

describe('FilesController', () => {
  const urls = new AttachmentUrlService();
  const controller = new FilesController(urls);

  it('serves a file for a valid signed link, with hardening headers', async () => {
    const { exp, sig } = signedQuery(urls, FILENAME);
    const { res, headers } = fakeResponse();

    await controller.serve(ISSUE_ID, FILENAME, exp, sig, res);

    expect(res.sendFile).toHaveBeenCalledTimes(1);
    const [absolute, options] = res.sendFile.mock.calls[0];
    expect(absolute).toBe(path.resolve(uploadDir, 'issues', ISSUE_ID, FILENAME));
    expect(options).toMatchObject({ dotfiles: 'deny' });
    expect(headers['content-type']).toBe('image/jpeg');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['content-security-policy']).toContain("default-src 'none'");
    expect(headers['content-disposition']).toBeUndefined();
  });

  it('403s without a signature, with a wrong one, or after expiry', () => {
    const { exp, sig } = signedQuery(urls, FILENAME);
    const { res } = fakeResponse();

    expect(() => controller.serve(ISSUE_ID, FILENAME, undefined, undefined, res)).toThrow(ForbiddenException);
    expect(() => controller.serve(ISSUE_ID, FILENAME, exp, 'f'.repeat(64), res)).toThrow(ForbiddenException);
    expect(() => controller.serve(ISSUE_ID, FILENAME, '1', sig, res)).toThrow(ForbiddenException);
    expect(res.sendFile).not.toHaveBeenCalled();
  });

  it("a link for one issue's file cannot be replayed against another issue", () => {
    const other = '22222222-2222-4222-8222-222222222222';
    const { exp, sig } = signedQuery(urls, FILENAME);
    const { res } = fakeResponse();
    expect(() => controller.serve(other, FILENAME, exp, sig, res)).toThrow(ForbiddenException);
  });

  it.each(['../secret.txt', '..%2Fsecret.txt', '.env', '.hidden.jpg', 'a/b.jpg', 'a\\b.jpg', 'x'.repeat(300), 'bad name.jpg', ''])(
    'rejects the filename %j before it ever reaches the disk (404)',
    (name) => {
      const { res } = fakeResponse();
      expect(() => controller.serve(ISSUE_ID, name, '9999999999', 'a'.repeat(64), res)).toThrow(NotFoundException);
      expect(res.sendFile).not.toHaveBeenCalled();
    },
  );

  it('forces legacy non-media files (e.g. an old .html upload) to download instead of rendering', async () => {
    const { exp, sig } = signedQuery(urls, 'legacy-page.html');
    const { res, headers } = fakeResponse();

    await controller.serve(ISSUE_ID, 'legacy-page.html', exp, sig, res);

    expect(headers['content-type']).toBe('application/octet-stream');
    expect(headers['content-disposition']).toBe('attachment');
    expect(headers['content-security-policy']).toContain('sandbox');
  });

  it('answers 404 JSON when the file is missing on disk (e.g. wiped by an ephemeral deploy)', async () => {
    const { exp, sig } = signedQuery(urls, 'gone.jpg');
    const { res } = fakeResponse();
    res.sendFile.mockImplementation((_a: string, _o: unknown, cb: (e?: Error) => void) => cb(new Error('ENOENT')));

    await controller.serve(ISSUE_ID, 'gone.jpg', exp, sig, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('redirects to a signed cloud URL when supabase storage is active', async () => {
    process.env.STORAGE_DRIVER = 'supabase';
    const storage = {
      uploadFile: vi.fn(),
      deleteFile: vi.fn(),
      getSignedReadUrl: vi.fn().mockResolvedValue('https://example.supabase.co/storage/v1/object/sign/issue-attachments/x'),
    };
    const cloudController = new FilesController(urls, storage);
    const { exp, sig } = signedQuery(urls, FILENAME);
    const { res } = fakeResponse();

    await cloudController.serve(ISSUE_ID, FILENAME, exp, sig, res);

    expect(storage.getSignedReadUrl).toHaveBeenCalledWith(`issues/${ISSUE_ID}/${FILENAME}`, 300, false);
    expect(res.redirect).toHaveBeenCalledWith(
      302,
      'https://example.supabase.co/storage/v1/object/sign/issue-attachments/x',
    );
  });
});
