/**
 * Sound of the team radio, on the browser's audio thread (AudioWorklet).
 * Loaded by src/lib/radioAudio.ts. Both ends work with 16,000 samples a second.
 */
const RATE = 16000;
const FRAME = 960; // 60 ms

/** Microphone → frames of 960 samples. */
class RadioCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / RATE;
    this.frame = new Float32Array(FRAME);
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
    this.position = 0;
    this.stopped = false;
    this.port.onmessage = () => {
      this.stopped = true;
    };
  }

  process([input]) {
    if (this.stopped) return false;
    const samples = input[0];
    if (!samples) return true;
    // The average of every ~3 samples becomes one: lowers the rate and, unlike
    // skipping samples, keeps high tones from turning into noise.
    for (const sample of samples) {
      this.sum += sample;
      this.count += 1;
      this.position += 1;
      if (this.position < this.step) continue;
      this.position -= this.step;
      this.frame[this.filled] = this.sum / this.count;
      this.filled += 1;
      this.sum = 0;
      this.count = 0;
      if (this.filled === FRAME) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(FRAME);
        this.filled = 0;
      }
    }
    return true;
  }
}

/**
 * Received frames → loudspeaker. Keeps a small reserve, because frames arrive
 * unevenly on mobile networks. The reserve grows when it was too small, and sound
 * that piled up behind a network hiccup is skipped, so the radio stays live.
 */
class RadioPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = RATE / sampleRate;
    this.reserve = RATE * 0.15;
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data === 'reset') this.reset();
      else if (data === 'end') this.ended = true;
      else {
        this.ended = false;
        this.frames.push(data);
        this.queued += data.length;
        if (this.queued > RATE * 1.5) {
          while (this.queued > this.reserve + FRAME) {
            this.queued -= this.frames.shift().length - this.offset;
            this.offset = 0;
          }
        }
      }
    };
  }

  reset() {
    this.frames = [];
    this.queued = 0; // samples left
    this.offset = 0; // position in frames[0], may lie between two samples
    this.last = 0;
    this.playing = false;
    this.ended = false;
  }

  process(_inputs, [output]) {
    const out = output[0];
    if (!this.playing && this.queued > 0 && (this.ended || this.queued >= this.reserve)) this.playing = true;
    for (let i = 0; i < out.length; i += 1) {
      if (this.playing && this.frames.length === 0) {
        this.playing = false;
        if (!this.ended) this.reserve = Math.min(this.reserve * 1.5, RATE * 0.5);
      }
      if (!this.playing) {
        this.last *= 0.9; // fades out instead of clicking
        out[i] = this.last;
        continue;
      }
      const frame = this.frames[0];
      const at = Math.floor(this.offset);
      const next = at + 1 < frame.length ? frame[at + 1] : (this.frames[1]?.[0] ?? frame[at]);
      this.last = frame[at] + (next - frame[at]) * (this.offset - at);
      out[i] = this.last;
      this.offset += this.step;
      this.queued -= this.step;
      if (this.offset >= frame.length) {
        this.offset -= frame.length;
        this.frames.shift();
        if (this.frames.length === 0) {
          this.offset = 0;
          this.queued = 0;
        }
      }
    }
    for (let c = 1; c < output.length; c += 1) output[c].set(out);
    return true;
  }
}

registerProcessor('radio-capture', RadioCapture);
registerProcessor('radio-player', RadioPlayer);
