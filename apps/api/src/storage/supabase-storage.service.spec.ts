import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStorageService } from './local-storage.service';
import { RoutingStorageService } from './routing-storage.service';
import { SupabaseStorageService } from './supabase-storage.service';

describe('SupabaseStorageService & RoutingStorageService', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('uploads to Supabase Storage and stores a canonical /uploads/ path', async () => {
    process.env.SUPABASE_STORAGE_BUCKET = 'evidence';
    const supabase = {
      uploadToStorage: vi.fn().mockResolvedValue(undefined),
      deleteFromStorage: vi.fn().mockResolvedValue(undefined),
      createSignedStorageUrl: vi.fn().mockResolvedValue('https://signed.example/file'),
    };

    const storage = new SupabaseStorageService(supabase as any);
    const file = {
      originalname: 'photo.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff]),
    } as Express.Multer.File;

    const url = await storage.uploadFile(file, 'issues/11111111-1111-4111-8111-111111111111');
    expect(url).toMatch(/^\/uploads\/issues\/11111111-1111-4111-8111-111111111111\/\d+-[a-f0-9]+\.jpg$/);
    expect(supabase.uploadToStorage).toHaveBeenCalledWith(
      'evidence',
      expect.stringMatching(/^issues\/11111111-1111-4111-8111-111111111111\/\d+-[a-f0-9]+\.jpg$/),
      file.buffer,
      'image/jpeg',
    );

    await storage.deleteFile(`${url}?exp=123&sig=abc`);
    expect(supabase.deleteFromStorage).toHaveBeenCalledWith(
      'evidence',
      url.replace('/uploads/', ''),
    );

    const signed = await storage.getSignedReadUrl(url.replace('/uploads/', ''), 300, false);
    expect(signed).toBe('https://signed.example/file');
  });

  it('routes to supabase on Render without UPLOAD_DIR and local otherwise', async () => {
    const local = { uploadFile: vi.fn().mockResolvedValue('local'), deleteFile: vi.fn() } as unknown as LocalStorageService;
    const cloud = {
      uploadFile: vi.fn().mockResolvedValue('cloud'),
      deleteFile: vi.fn(),
      getSignedReadUrl: vi.fn().mockResolvedValue('https://cloud'),
    } as unknown as SupabaseStorageService;

    const router = new RoutingStorageService(local, cloud);
    const file = {} as Express.Multer.File;

    delete process.env.RENDER;
    delete process.env.STORAGE_DRIVER;
    delete process.env.SUPABASE_STORAGE_BUCKET;
    await expect(router.uploadFile(file, 'issues/1')).resolves.toBe('local');

    process.env.RENDER = 'true';
    delete process.env.UPLOAD_DIR;
    await expect(router.uploadFile(file, 'issues/1')).resolves.toBe('cloud');
  });
});
