import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttachmentUrlService } from './attachment-url.service';

const SECRET = 'a'.repeat(48);
const FILE_URL = '/uploads/issues/11111111-1111-4111-8111-111111111111/1700000000000-abcdef.jpg';
const RELATIVE = 'issues/11111111-1111-4111-8111-111111111111/1700000000000-abcdef.jpg';

function parse(signed: string) {
  const url = new URL(signed, 'http://localhost');
  return { path: url.pathname, exp: url.searchParams.get('exp') ?? undefined, sig: url.searchParams.get('sig') ?? undefined };
}

describe('AttachmentUrlService', () => {
  const service = new AttachmentUrlService();
  const saved = { ...process.env };

  beforeEach(() => {
    process.env.UPLOAD_URL_SECRET = SECRET;
    delete process.env.JWT_SECRET;
    delete process.env.UPLOAD_URL_TTL_SECONDS;
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it('signs a local path into a time-limited link and verifies it', () => {
    const now = 1_800_000_000_000;
    const { path, exp, sig } = parse(service.sign(FILE_URL, now));

    expect(path).toBe(FILE_URL);
    expect(Number(exp)).toBe(1_800_000_000 + 3600);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(service.verify(RELATIVE, exp, sig, now + 1000)).toBe(true);
  });

  it('honours UPLOAD_URL_TTL_SECONDS', () => {
    process.env.UPLOAD_URL_TTL_SECONDS = '60';
    const { exp } = parse(service.sign(FILE_URL, 1_800_000_000_000));
    expect(Number(exp)).toBe(1_800_000_060);
  });

  it('expires', () => {
    const now = 1_800_000_000_000;
    const { exp, sig } = parse(service.sign(FILE_URL, now));
    expect(service.verify(RELATIVE, exp, sig, now + 3600 * 1000 - 1)).toBe(true);
    expect(service.verify(RELATIVE, exp, sig, now + 3600 * 1000 + 1001)).toBe(false);
  });

  it('rejects a link for a different file', () => {
    const { exp, sig } = parse(service.sign(FILE_URL));
    expect(service.verify('issues/22222222-2222-4222-8222-222222222222/1700000000000-abcdef.jpg', exp, sig)).toBe(false);
    expect(service.verify(RELATIVE.replace('abcdef', 'abcdeg'), exp, sig)).toBe(false);
  });

  it('rejects a tampered expiry (cannot extend your own link)', () => {
    const { exp, sig } = parse(service.sign(FILE_URL));
    expect(service.verify(RELATIVE, String(Number(exp) + 86_400), sig)).toBe(false);
  });

  it('rejects a flipped signature bit', () => {
    const { exp, sig } = parse(service.sign(FILE_URL));
    const flipped = (sig![0] === '0' ? '1' : '0') + sig!.slice(1);
    expect(service.verify(RELATIVE, exp, flipped)).toBe(false);
  });

  it.each([
    ['missing exp', undefined, 'a'.repeat(64)],
    ['missing sig', '9999999999', undefined],
    ['non-numeric exp', 'tomorrow', 'a'.repeat(64)],
    ['negative exp', '-1', 'a'.repeat(64)],
    ['short sig', '9999999999', 'abcd'],
    ['uppercase/non-hex sig', '9999999999', 'Z'.repeat(64)],
    ['array-ish exp', '1,2', 'a'.repeat(64)],
  ])('rejects malformed input: %s', (_label, exp, sig) => {
    expect(service.verify(RELATIVE, exp as any, sig as any)).toBe(false);
  });

  it('a link signed with one secret does not verify under another (rotation invalidates old links)', () => {
    const { exp, sig } = parse(service.sign(FILE_URL));
    process.env.UPLOAD_URL_SECRET = 'b'.repeat(48);
    expect(service.verify(RELATIVE, exp, sig)).toBe(false);
  });

  it('falls back to the legacy JWT_SECRET only when UPLOAD_URL_SECRET is unset', () => {
    delete process.env.UPLOAD_URL_SECRET;
    process.env.JWT_SECRET = 'c'.repeat(48);
    const { exp, sig } = parse(service.sign(FILE_URL));
    expect(service.verify(RELATIVE, exp, sig)).toBe(true);
  });

  it('leaves external storage URLs untouched', () => {
    expect(service.sign('https://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg');
  });

  it('refuses to sign in production without a configured secret instead of using a guessable key', () => {
    delete process.env.UPLOAD_URL_SECRET;
    delete process.env.JWT_SECRET;
    process.env.NODE_ENV = 'production';
    expect(() => service.sign(FILE_URL)).toThrow('UPLOAD_URL_SECRET is required in production');
  });
});
