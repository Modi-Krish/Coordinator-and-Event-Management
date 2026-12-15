import { describe, it, expect } from 'vitest';
import {
  BadRequestException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { detectFileType, validateUpload } from './upload-validation';

const pad = (head: Buffer, total = 64) => Buffer.concat([head, Buffer.alloc(Math.max(0, total - head.length), 7)]);
const ftyp = (brand: string) => pad(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp'), Buffer.from(brand)]));

const SAMPLES = {
  jpeg: pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
  png: pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  gif87: pad(Buffer.from('GIF87a')),
  gif89: pad(Buffer.from('GIF89a')),
  webp: pad(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP')])),
  mp4: ftyp('isom'),
  mp4v2: ftyp('mp42'),
  mov: ftyp('qt  '),
  webm: pad(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from([0x42, 0x82, 0x84]), Buffer.from('webm')])),
};

const file = (buffer: Buffer, size = buffer.length) =>
  ({ buffer, size, originalname: 'x', mimetype: 'x' }) as unknown as Express.Multer.File;

describe('detectFileType (magic bytes)', () => {
  it.each([
    ['jpeg', 'image/jpeg', 'jpg'],
    ['png', 'image/png', 'png'],
    ['gif87', 'image/gif', 'gif'],
    ['gif89', 'image/gif', 'gif'],
    ['webp', 'image/webp', 'webp'],
    ['mp4', 'video/mp4', 'mp4'],
    ['mp4v2', 'video/mp4', 'mp4'],
    ['mov', 'video/quicktime', 'mov'],
    ['webm', 'video/webm', 'webm'],
  ] as const)('recognises %s', (name, mime, ext) => {
    expect(detectFileType(SAMPLES[name])).toEqual({ mime, ext });
  });

  it.each([
    ['HTML', Buffer.from('<!doctype html><script>alert(1)</script>')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')],
    ['PDF', Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj')],
    ['a Windows executable', pad(Buffer.from('MZ'))],
    ['a shell script', Buffer.from('#!/bin/sh\nrm -rf /\n')],
    ['plain text', Buffer.from('hello world, this is not an image')],
    ['an HEIC image (browsers cannot show it)', ftyp('heic')],
    ['a Matroska video that is not WebM', pad(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('matroska')]))],
    ['a truncated header', Buffer.from([0xff, 0xd8, 0xff])],
    ['an empty buffer', Buffer.alloc(0)],
  ])('rejects %s', (_label, buf) => {
    expect(detectFileType(buf)).toBeNull();
  });

  it('is not fooled by a script that merely starts with image-like text', () => {
    expect(detectFileType(Buffer.from('GIF8 <script>alert(1)</script> padding padding'))).toBeNull();
  });

  it('is not fooled by an HTML file polyglot that starts with RIFF but is not WEBP', () => {
    const polyglot = pad(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVE')]));
    expect(detectFileType(polyglot)).toBeNull();
  });
});

describe('validateUpload', () => {
  const MAX = 1024;

  it('400s when there is no file at all', () => {
    expect(() => validateUpload(undefined, MAX)).toThrow(BadRequestException);
  });

  it('400s on an empty file', () => {
    expect(() => validateUpload(file(Buffer.alloc(0)), MAX)).toThrow(BadRequestException);
  });

  it('413s a file over the limit, using the real size not the name', () => {
    expect(() => validateUpload(file(SAMPLES.jpeg, MAX + 1), MAX)).toThrow(PayloadTooLargeException);
  });

  it('accepts a file exactly at the limit', () => {
    expect(validateUpload(file(SAMPLES.jpeg, MAX), MAX)).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
  });

  it('415s unsupported content regardless of the claimed name or MIME type', () => {
    const html = Buffer.from('<html><body><script>alert(document.cookie)</script></body></html>');
    const lying = { buffer: html, size: html.length, originalname: 'holiday.jpg', mimetype: 'image/jpeg' } as any;
    expect(() => validateUpload(lying, MAX)).toThrow(UnsupportedMediaTypeException);
  });

  it('returns the canonical type, ignoring a mismatched client extension', () => {
    const lying = { buffer: SAMPLES.png, size: SAMPLES.png.length, originalname: 'a.exe', mimetype: 'application/x-msdownload' } as any;
    expect(validateUpload(lying, MAX)).toEqual({ mime: 'image/png', ext: 'png' });
  });
});
