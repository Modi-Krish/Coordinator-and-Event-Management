/** Browser helpers for calls: relay servers, microphone/camera access, ringing. */

const STUN_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

/**
 * STUN is enough when at least one side accepts direct traffic. Two people behind
 * strict networks (mobile data, company firewalls) need a TURN relay, which has to
 * be configured. These values are part of the public JavaScript.
 */
function configuredServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [];

  const turnUrls = (process.env.NEXT_PUBLIC_TURN_URL ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  if (turnUrls.length > 0) {
    servers.push({
      urls: turnUrls,
      username: process.env.NEXT_PUBLIC_TURN_USERNAME,
      credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
    });
  }

  const list = process.env.NEXT_PUBLIC_ICE_SERVERS?.trim();
  if (list) {
    try {
      const parsed = JSON.parse(list);
      if (Array.isArray(parsed)) servers.push(...parsed);
    } catch {
      console.error('NEXT_PUBLIC_ICE_SERVERS is not valid JSON and is ignored.');
    }
  }
  return servers;
}

export function createPeerConnection(): RTCPeerConnection {
  // One connection for sound and picture halves the number of candidates.
  const options: RTCConfiguration = { bundlePolicy: 'max-bundle' };
  try {
    return new RTCPeerConnection({ ...options, iceServers: [...STUN_SERVERS, ...configuredServers()] });
  } catch (err) {
    // The browser refuses the whole list when one entry is wrong (e.g. no password).
    console.error('The configured TURN/ICE servers were refused by the browser and are ignored:', err);
    return new RTCPeerConnection({ ...options, iceServers: STUN_SERVERS });
  }
}

const AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

/** Microphone, plus the camera when asked for and possible. Throws when there is no microphone. */
export async function openMicrophoneAndCamera(withCamera: boolean): Promise<MediaStream> {
  if (!navigator.mediaDevices) throw new DOMException('', 'SecurityError');
  if (withCamera) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: true });
    } catch {
      // No camera, camera in use, or camera refused: a call with sound is better than none.
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: AUDIO });
}

export function describeMediaError(err: unknown): string {
  switch (err instanceof DOMException ? err.name : '') {
    case 'NotAllowedError':
      return 'The microphone is blocked for this site. Allow it in your browser, then try again.';
    case 'NotFoundError':
      return 'No microphone was found. Connect one, then try again.';
    case 'NotReadableError':
      return 'The microphone is in use by another program. Close it, then try again.';
    case 'SecurityError':
      return 'Browsers only allow calls over a secure (https) connection.';
    default:
      return 'The microphone could not be opened.';
  }
}

/** crypto.randomUUID() exists only on https and localhost. */
export function newCallId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Plays a ringtone until the returned function is called. Silent if the browser blocks sound. */
export function startRinging(): () => void {
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    return () => {};
  }
  const ring = () => {
    [0, 0.4].forEach((offset) => {
      const tone = context.createOscillator();
      const volume = context.createGain();
      const at = context.currentTime + offset;
      tone.frequency.value = offset ? 660 : 520;
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.15, at + 0.03);
      volume.gain.linearRampToValueAtTime(0, at + 0.35);
      tone.connect(volume).connect(context.destination);
      tone.start(at);
      tone.stop(at + 0.4);
    });
  };
  ring();
  const timer = setInterval(ring, 2_000);
  return () => {
    clearInterval(timer);
    void context.close();
  };
}
