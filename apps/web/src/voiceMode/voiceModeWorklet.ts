import { PcmResampler } from "../speech/pcmResampler";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

/** 50 ms at 16 kHz: short enough to hear a pause promptly. */
const FRAME_SAMPLES = 800;

class VoiceModeCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new PcmResampler(sampleRate);
  private frame = new Float32Array(FRAME_SAMPLES);
  private length = 0;

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    const mono = new Float32Array(channels[0].length);
    for (const channel of channels)
      for (let i = 0; i < mono.length; i++) mono[i]! += channel[i]! / channels.length;
    for (const sample of this.resampler.push(mono)) {
      this.frame[this.length++] = sample;
      if (this.length < FRAME_SAMPLES) continue;
      const frame = this.frame;
      this.port.postMessage(frame, [frame.buffer]);
      this.frame = new Float32Array(FRAME_SAMPLES);
      this.length = 0;
    }
    return true;
  }
}

registerProcessor("t3-voice-mode-capture", VoiceModeCaptureProcessor);
