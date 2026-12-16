import { describe, expect, it } from 'vitest';
import {
  MAX_SIGNAL_BYTES,
  isUuid,
  parseCallPeerPayload,
  parseCallSignalPayload,
  parseLocationPayload,
  parseSharingPayload,
} from './payloads';

const UUID = '3f2b8c1e-5d4a-4e7b-9a10-1c2d3e4f5a6b';

describe('parseLocationPayload', () => {
  it('accepts a normal fix, with or without accuracy', () => {
    expect(parseLocationPayload({ lat: 12.97, lng: 77.59 })).toEqual({ lat: 12.97, lng: 77.59 });
    expect(parseLocationPayload({ lat: -33.9, lng: 151.2, accuracy: 12.5 })).toEqual({
      lat: -33.9,
      lng: 151.2,
      accuracy: 12.5,
    });
  });

  it('accepts the exact boundaries', () => {
    expect(parseLocationPayload({ lat: 90, lng: 180 })).not.toBeNull();
    expect(parseLocationPayload({ lat: -90, lng: -180 })).not.toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', '12,77'],
    ['an array', [12, 77]],
    ['no lng', { lat: 1 }],
    ['latitude out of range', { lat: 90.0001, lng: 0 }],
    ['longitude out of range', { lat: 0, lng: -180.5 }],
    ['NaN', { lat: NaN, lng: 0 }],
    ['Infinity', { lat: 0, lng: Infinity }],
    ['numbers as strings', { lat: '12.9', lng: '77.5' }],
    ['negative accuracy', { lat: 1, lng: 1, accuracy: -1 }],
    ['absurd accuracy', { lat: 1, lng: 1, accuracy: 1e9 }],
    ['accuracy as a string', { lat: 1, lng: 1, accuracy: 'high' }],
  ])('rejects %s', (_label, input) => {
    expect(parseLocationPayload(input)).toBeNull();
  });

  it('drops unknown keys so a client cannot smuggle extra data into the broadcast', () => {
    expect(parseLocationPayload({ lat: 1, lng: 2, userId: 'someone-else', evil: true })).toEqual({ lat: 1, lng: 2 });
  });
});

describe('parseSharingPayload', () => {
  it('accepts only a real boolean', () => {
    expect(parseSharingPayload({ enabled: true })).toEqual({ enabled: true });
    expect(parseSharingPayload({ enabled: false })).toEqual({ enabled: false });
    expect(parseSharingPayload({ enabled: 'true' })).toBeNull();
    expect(parseSharingPayload({ enabled: 1 })).toBeNull();
    expect(parseSharingPayload({})).toBeNull();
    expect(parseSharingPayload(undefined)).toBeNull();
  });
});

describe('parseCallSignalPayload', () => {
  const offer = { type: 'offer', sdp: 'v=0\r\n...' };

  it('accepts offer / answer / candidate to a UUID target', () => {
    for (const type of ['offer', 'answer', 'candidate']) {
      expect(parseCallSignalPayload({ targetUserId: UUID, signal: { type, sdp: 'x' } })).not.toBeNull();
    }
  });

  it('keeps only the validated isVideo flag', () => {
    expect(parseCallSignalPayload({ targetUserId: UUID, signal: offer, isVideo: true })?.isVideo).toBe(true);
    expect(parseCallSignalPayload({ targetUserId: UUID, signal: offer, isVideo: 'yes' })?.isVideo).toBeUndefined();
  });

  it('passes the call id on only when it is a UUID', () => {
    expect(parseCallSignalPayload({ targetUserId: UUID, signal: offer, callId: UUID })?.callId).toBe(UUID);
    expect(parseCallSignalPayload({ targetUserId: UUID, signal: offer, callId: { a: 1 } })?.callId).toBeUndefined();
  });

  it('does not pass through unknown top-level fields (e.g. a forged callerName)', () => {
    const parsed = parseCallSignalPayload({ targetUserId: UUID, signal: offer, callerName: 'The CEO' });
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty('callerName');
  });

  it.each([
    ['a non-UUID target', { targetUserId: 'admin', signal: offer }],
    ['a missing target', { signal: offer }],
    ['no signal', { targetUserId: UUID }],
    ['an unknown signal type', { targetUserId: UUID, signal: { type: 'exec', sdp: 'x' } }],
    ['a signal without a type', { targetUserId: UUID, signal: { sdp: 'x' } }],
    ['an array signal', { targetUserId: UUID, signal: [offer] }],
    ['null', null],
  ])('rejects %s', (_label, input) => {
    expect(parseCallSignalPayload(input)).toBeNull();
  });

  it('rejects an oversized signal (relay abuse)', () => {
    const huge = { type: 'offer', sdp: 'x'.repeat(MAX_SIGNAL_BYTES + 1) };
    expect(parseCallSignalPayload({ targetUserId: UUID, signal: huge })).toBeNull();
  });
});

describe('parseCallPeerPayload', () => {
  it('keeps the call id and a known reason, and drops anything else', () => {
    expect(parseCallPeerPayload({ callerId: UUID, callId: UUID, reason: 'busy' })).toEqual({
      callerId: UUID,
      callId: UUID,
      reason: 'busy',
    });
    const odd = parseCallPeerPayload({ callerId: UUID, callId: 'x', reason: '<b>hi</b>', name: 'The CEO' });
    expect(odd).toEqual({ callerId: UUID });
    expect(odd).not.toHaveProperty('name');
  });

  it('requires a UUID callerId', () => {
    expect(parseCallPeerPayload({ callerId: UUID })).toEqual({ callerId: UUID });
    expect(parseCallPeerPayload({ callerId: 'nope' })).toBeNull();
    expect(parseCallPeerPayload({})).toBeNull();
    expect(parseCallPeerPayload('x')).toBeNull();
  });
});

describe('isUuid', () => {
  it('is strict', () => {
    expect(isUuid(UUID)).toBe(true);
    expect(isUuid(UUID.toUpperCase())).toBe(true);
    expect(isUuid(`${UUID} `)).toBe(false);
    expect(isUuid(`'; DROP TABLE users;--`)).toBe(false);
    expect(isUuid(123)).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});
