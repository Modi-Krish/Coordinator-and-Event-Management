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

/** Why a call ended; shown to the other person. Anything else is dropped. */
export const CALL_END_REASONS = new Set(['busy', 'declined', 'ended', 'no-answer', 'failed']);

export interface CallSignalPayload {
  targetUserId: string;
  callId?: string;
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
    callId: isUuid(data.callId) ? data.callId : undefined,
    signal: signal as CallSignalPayload['signal'],
    isVideo: typeof data.isVideo === 'boolean' ? data.isVideo : undefined,
  };
}

export interface CallPeerPayload {
  callerId: string;
  callId?: string;
  reason?: string;
}

/**
 * `call:accept` / `call:reject` carry the id of the other party, the id of the
 * call they belong to (so a late message cannot end a newer call) and, for a
 * rejection, the reason.
 */
export function parseCallPeerPayload(data: unknown): CallPeerPayload | null {
  if (!isRecord(data) || !isUuid(data.callerId)) return null;
  return {
    callerId: data.callerId,
    callId: isUuid(data.callId) ? data.callId : undefined,
    reason:
      typeof data.reason === 'string' && CALL_END_REASONS.has(data.reason) ? data.reason : undefined,
  };
}

/** The dial of the team radio: 88.0 to 108.0 in steps of 0.1, like an FM radio. */
export const RADIO_MIN = 88;
export const RADIO_MAX = 108;
/** One packet is 60 ms of sound in 484 bytes; leave some room for other clients. */
export const MAX_RADIO_PACKET_BYTES = 1024;

export function parseRadioFrequency(data: unknown): number | null {
  if (!isRecord(data) || !isFiniteNumber(data.frequency)) return null;
  const { frequency } = data;
  const rounded = Math.round(frequency * 10) / 10;
  if (Math.abs(rounded - frequency) > 1e-6 || rounded < RADIO_MIN || rounded > RADIO_MAX) return null;
  return rounded;
}

export function parseRadioAudio(data: unknown): Buffer | null {
  return Buffer.isBuffer(data) && data.length > 4 && data.length <= MAX_RADIO_PACKET_BYTES ? data : null;
}
