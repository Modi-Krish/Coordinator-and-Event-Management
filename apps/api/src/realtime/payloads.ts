/**
 * Parsers for client-supplied WebSocket payloads. Anything that does not match
 * is rejected (`null`) before it reaches the database or another user.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Serialized size cap for a WebRTC signal (SDP offers are a few KB). */
export const MAX_SIGNAL_BYTES = 20 * 1024;

export const SIGNAL_TYPES = new Set(['offer', 'answer', 'candidate']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

export interface LocationPayload {
  lat: number;
  lng: number;
  accuracy?: number;
}

export function parseLocationPayload(data: unknown): LocationPayload | null {
  if (!isRecord(data)) return null;
  const { lat, lng, accuracy } = data;
  if (!isFiniteNumber(lat) || lat < -90 || lat > 90) return null;
  if (!isFiniteNumber(lng) || lng < -180 || lng > 180) return null;
  if (accuracy === undefined || accuracy === null) return { lat, lng };
  if (!isFiniteNumber(accuracy) || accuracy < 0 || accuracy > 100_000) return null;
  return { lat, lng, accuracy };
}

export function parseSharingPayload(data: unknown): { enabled: boolean } | null {
  return isRecord(data) && typeof data.enabled === 'boolean' ? { enabled: data.enabled } : null;
}

export interface CallSignalPayload {
  targetUserId: string;
  signal: Record<string, unknown> & { type: string };
  isVideo?: boolean;
}

export function parseCallSignalPayload(data: unknown): CallSignalPayload | null {
  if (!isRecord(data) || !isUuid(data.targetUserId) || !isRecord(data.signal)) return null;
  const { signal } = data;
  if (typeof signal.type !== 'string' || !SIGNAL_TYPES.has(signal.type)) return null;
  if (JSON.stringify(signal).length > MAX_SIGNAL_BYTES) return null;
  return {
    targetUserId: data.targetUserId,
    signal: signal as CallSignalPayload['signal'],
    isVideo: typeof data.isVideo === 'boolean' ? data.isVideo : undefined,
  };
}

/** `call:accept` / `call:reject` carry only the id of the other party. */
export function parseCallPeerPayload(data: unknown): { callerId: string } | null {
  return isRecord(data) && isUuid(data.callerId) ? { callerId: data.callerId } : null;
}
