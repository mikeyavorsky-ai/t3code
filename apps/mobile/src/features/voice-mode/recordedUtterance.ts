import { UTTERANCE_PREROLL_MS } from "@t3tools/client-runtime/voice-mode";

const SAMPLES_PER_MS = 16;

/** Decoded 16 kHz Int16 audio from just before the speech on, as the gateway's Float32 samples. */
export function recordedUtterance(pcm: Uint8Array, speechStartMs: number): Float32Array {
  const samples = new Int16Array(
    Uint8Array.from(pcm.subarray(0, pcm.byteLength - (pcm.byteLength % 2))).buffer,
  );
  const start = Math.max(0, Math.floor((speechStartMs - UTTERANCE_PREROLL_MS) * SAMPLES_PER_MS));
  return Float32Array.from(
    samples.subarray(Math.min(start, samples.length)),
    (each) => each / 32768,
  );
}

/**
 * The samples of a 16-bit WAV file still being recorded. Its header is not final yet, so whatever
 * follows the data chunk's header counts.
 */
export function recordingSoFar(wav: Uint8Array): Uint8Array | null {
  const limit = Math.min(wav.byteLength - 8, 16_384);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  if (limit < 12 || tag(0) !== "RIFF") return null;
  for (let at = 12; at <= limit;) {
    if (tag(at) === "data") return wav.subarray(at + 8);
    const size = view.getUint32(at + 4, true);
    at += 8 + size + (size % 2);
  }
  return null;
}
