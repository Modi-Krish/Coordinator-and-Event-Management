import { decodePacket, encodePacket, type CodecState } from "./radioCodec";

/** Loudspeaker and microphone of the team radio. One instance while the radio is on. */
export class RadioAudio {
  private readonly context: AudioContext;
  private readonly ready: Promise<AudioWorkletNode>;
  private player: AudioWorkletNode | null = null;
  private closeMic: (() => void) | null = null;
  private closed = false;

  /** Call this from a click: browsers start sound only after one. */
  constructor(onBlockedChange: (blocked: boolean) => void) {
    this.context = new AudioContext({ latencyHint: "interactive" });
    if (!this.context.audioWorklet) {
      void this.context.close();
      throw new DOMException("", "SecurityError"); // only exists on https and localhost
    }
    const report = () => {
      if (!this.closed) onBlockedChange(this.context.state !== "running");
    };
    this.context.onstatechange = report;
    this.ready = this.context.audioWorklet.addModule("/radio-audio.js").then(() => {
      const player = new AudioWorkletNode(this.context, "radio-player", { numberOfInputs: 0, outputChannelCount: [1] });
      player.connect(this.context.destination);
      this.player = player;
      report();
      return player;
    });
    this.resume();
  }

  /** Resolves when the radio can be heard; rejects when the browser cannot do it. */
  whenReady(): Promise<unknown> {
    return this.ready;
  }

  /** Phones pause the sound during phone calls and while locked. */
  resume(): void {
    if (!this.closed && this.context.state !== "running") this.context.resume().catch(() => {});
  }

  play(packet: ArrayBuffer): void {
    const samples = decodePacket(packet);
    this.player?.port.postMessage(samples, [samples.buffer]);
  }

  /** The speaker has finished: play the rest without waiting for more. */
  finishPlaying(): void {
    this.player?.port.postMessage("end");
  }

  stopPlaying(): void {
    this.player?.port.postMessage("reset");
  }

  /**
   * Opens the microphone and delivers packets until stopTalking(). Opening can take
   * a while (permission question), so `isWanted` is asked again afterwards; false
   * means that the microphone was closed again at once.
   */
  async startTalking(onPacket: (packet: ArrayBuffer) => void, isWanted: () => boolean): Promise<boolean> {
    if (!navigator.mediaDevices) throw new DOMException("", "SecurityError");
    const [stream] = await Promise.all([
      navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      }),
      this.ready,
    ]);
    const release = () => stream.getTracks().forEach((t) => t.stop());
    if (this.closed || !isWanted()) {
      release();
      return false;
    }

    this.stopTalking();
    const source = this.context.createMediaStreamSource(stream);
    const capture = new AudioWorkletNode(this.context, "radio-capture", { numberOfOutputs: 0 });
    const state: CodecState = { sample: 0, index: 0 };
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => onPacket(encodePacket(data, state));
    source.connect(capture);
    this.closeMic = () => {
      capture.port.onmessage = null;
      capture.port.postMessage("stop");
      source.disconnect();
      release();
    };
    return true;
  }

  stopTalking(): void {
    this.closeMic?.();
    this.closeMic = null;
  }

  /** A short tone: "over" (somebody finished) or "busy" (wait for your turn). */
  beep(kind: "over" | "busy"): void {
    if (this.context.state !== "running") return;
    const tone = this.context.createOscillator();
    const volume = this.context.createGain();
    const start = this.context.currentTime + (kind === "over" ? 0.25 : 0);
    const length = kind === "over" ? 0.09 : 0.3;
    tone.frequency.value = kind === "over" ? 1200 : 300;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.08, start + 0.01);
    volume.gain.setValueAtTime(0.08, start + length - 0.02);
    volume.gain.linearRampToValueAtTime(0, start + length);
    tone.connect(volume).connect(this.context.destination);
    tone.start(start);
    tone.stop(start + length);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopTalking();
    this.context.onstatechange = null;
    void this.context.close();
  }
}
