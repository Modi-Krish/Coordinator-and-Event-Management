/**
 * IMA ADPCM: 4 bits per sample instead of 16, so one voice needs about 8 KB a
 * second. Chosen over Opus because it needs no codec support from the browser.
 *
 * Every packet starts with the decoder state (first sample, step index), so a lost
 * packet only costs its own 60 ms.
 */
const INDEX_CHANGE = [-1, -1, -1, -1, 2, 4, 6, 8];
const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
  7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const HEADER = 4;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface CodecState {
  sample: number;
  index: number;
}

/** What both sides do with a 4-bit code; keeps encoder and decoder in step. */
function advance(state: CodecState, code: number): void {
  const step = STEPS[state.index];
  let change = step >> 3;
  if (code & 4) change += step;
  if (code & 2) change += step >> 1;
  if (code & 1) change += step >> 2;
  state.sample = clamp(state.sample + (code & 8 ? -change : change), -32768, 32767);
  state.index = clamp(state.index + INDEX_CHANGE[code & 7], 0, STEPS.length - 1);
}

/** `state` carries over from one packet to the next. Expects an even number of samples. */
export function encodePacket(samples: Float32Array, state: CodecState): ArrayBuffer {
  const packet = new ArrayBuffer(HEADER + samples.length / 2);
  const view = new DataView(packet);
  view.setInt16(0, state.sample, true);
  view.setUint8(2, state.index);

  for (let i = 0; i < samples.length; i += 1) {
    const target = Math.round(clamp(samples[i], -1, 1) * 32767);
    let rest = target - state.sample;
    let code = 0;
    if (rest < 0) {
      code = 8;
      rest = -rest;
    }
    let step = STEPS[state.index];
    for (const bit of [4, 2, 1]) {
      if (rest >= step) {
        code |= bit;
        rest -= step;
      }
      step >>= 1;
    }
    advance(state, code);
    const at = HEADER + (i >> 1);
    view.setUint8(at, view.getUint8(at) | (i & 1 ? code << 4 : code));
  }
  return packet;
}

export function decodePacket(packet: ArrayBuffer): Float32Array {
  const view = new DataView(packet);
  if (packet.byteLength <= HEADER) return new Float32Array(0);
  const state: CodecState = { sample: view.getInt16(0, true), index: clamp(view.getUint8(2), 0, STEPS.length - 1) };
  const samples = new Float32Array((packet.byteLength - HEADER) * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const byte = view.getUint8(HEADER + (i >> 1));
    advance(state, i & 1 ? byte >> 4 : byte & 15);
    samples[i] = state.sample / 32768;
  }
  return samples;
}
