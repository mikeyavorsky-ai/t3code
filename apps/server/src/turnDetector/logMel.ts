/** Whisper's log-mel features for exactly eight seconds, the input Smart Turn was trained on. */
export const TURN_SAMPLES = 8 * 16_000;
export const TURN_MELS = 80;
export const TURN_FRAMES = 800;
const FFT_SIZE = 400;
const HOP = 160;
const BINS = FFT_SIZE / 2 + 1;

/** Mixed radix: halves down to a naive 25-point transform (400 = 16 × 25). */
function fft(re: Float64Array, im: Float64Array): void {
  const size = re.length;
  if (size % 2 === 1) {
    const inRe = re.slice();
    const inIm = im.slice();
    for (let k = 0; k < size; k++) {
      let sumRe = 0;
      let sumIm = 0;
      for (let n = 0; n < size; n++) {
        const index = (k * n) % size;
        const cos = COS25[index]!;
        const sin = SIN25[index]!;
        sumRe += inRe[n]! * cos - inIm[n]! * sin;
        sumIm += inRe[n]! * sin + inIm[n]! * cos;
      }
      re[k] = sumRe;
      im[k] = sumIm;
    }
    return;
  }
  const half = size / 2;
  const evenRe = new Float64Array(half);
  const evenIm = new Float64Array(half);
  const oddRe = new Float64Array(half);
  const oddIm = new Float64Array(half);
  for (let n = 0; n < half; n++) {
    evenRe[n] = re[2 * n]!;
    evenIm[n] = im[2 * n]!;
    oddRe[n] = re[2 * n + 1]!;
    oddIm[n] = im[2 * n + 1]!;
  }
  fft(evenRe, evenIm);
  fft(oddRe, oddIm);
  const step = FFT_SIZE / size;
  for (let k = 0; k < half; k++) {
    const cos = COS[k * step]!;
    const sin = SIN[k * step]!;
    const twRe = oddRe[k]! * cos - oddIm[k]! * sin;
    const twIm = oddRe[k]! * sin + oddIm[k]! * cos;
    re[k] = evenRe[k]! + twRe;
    im[k] = evenIm[k]! + twIm;
    re[k + half] = evenRe[k]! - twRe;
    im[k + half] = evenIm[k]! - twIm;
  }
}

const COS = Float64Array.from({ length: FFT_SIZE }, (_, k) =>
  Math.cos((2 * Math.PI * k) / FFT_SIZE),
);
const SIN = Float64Array.from(
  { length: FFT_SIZE },
  (_, k) => -Math.sin((2 * Math.PI * k) / FFT_SIZE),
);
const COS25 = Float64Array.from({ length: 25 }, (_, k) => Math.cos((2 * Math.PI * k) / 25));
const SIN25 = Float64Array.from({ length: 25 }, (_, k) => -Math.sin((2 * Math.PI * k) / 25));
const WINDOW = Float64Array.from(
  { length: FFT_SIZE },
  (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / FFT_SIZE),
);

const hzToMel = (hz: number) =>
  hz < 1000 ? (3 * hz) / 200 : 15 + (Math.log(hz / 1000) * 27) / Math.log(6.4);
const melToHz = (mel: number) =>
  mel < 15 ? (200 * mel) / 3 : 1000 * Math.exp((Math.log(6.4) * (mel - 15)) / 27);

/** Slaney-normalized triangular filters, 0–8 kHz. */
const FILTERS = (() => {
  const top = hzToMel(8000);
  const edges = Array.from({ length: TURN_MELS + 2 }, (_, at) =>
    melToHz((top * at) / (TURN_MELS + 1)),
  );
  return Array.from({ length: TURN_MELS }, (_, mel) => {
    const [low, center, high] = [edges[mel]!, edges[mel + 1]!, edges[mel + 2]!];
    return Float64Array.from({ length: BINS }, (_, bin) => {
      const hz = (bin * 16_000) / FFT_SIZE;
      const slope = Math.min((hz - low) / (center - low), (high - hz) / (high - center));
      return Math.max(0, slope) * (2 / (high - low));
    });
  });
})();

export function turnLogMel(samples: Float32Array): Float32Array {
  // The end of the speech decides; shorter recordings are padded in front.
  const audio = new Float64Array(TURN_SAMPLES);
  const kept = samples.subarray(Math.max(0, samples.length - TURN_SAMPLES));
  audio.set(kept, TURN_SAMPLES - kept.length);
  let mean = 0;
  for (const sample of audio) mean += sample;
  mean /= TURN_SAMPLES;
  let variance = 0;
  for (const sample of audio) variance += (sample - mean) ** 2;
  const scale = 1 / Math.sqrt(variance / TURN_SAMPLES + 1e-7);
  for (let at = 0; at < TURN_SAMPLES; at++) audio[at] = (audio[at]! - mean) * scale;

  // Reflect at both ends, as a centered transform does.
  const at = (index: number) => {
    const reflected =
      index < 0 ? -index : index >= TURN_SAMPLES ? 2 * TURN_SAMPLES - 2 - index : index;
    return audio[reflected]!;
  };
  const features = new Float32Array(TURN_MELS * TURN_FRAMES);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const power = new Float64Array(BINS);
  let peak = -Infinity;
  for (let frame = 0; frame < TURN_FRAMES; frame++) {
    const start = frame * HOP - FFT_SIZE / 2;
    for (let n = 0; n < FFT_SIZE; n++) re[n] = at(start + n) * WINDOW[n]!;
    im.fill(0);
    fft(re, im);
    for (let bin = 0; bin < BINS; bin++) power[bin] = re[bin]! ** 2 + im[bin]! ** 2;
    for (let mel = 0; mel < TURN_MELS; mel++) {
      const filter = FILTERS[mel]!;
      let energy = 0;
      for (let bin = 0; bin < BINS; bin++) energy += filter[bin]! * power[bin]!;
      const value = Math.log10(Math.max(1e-10, energy));
      features[mel * TURN_FRAMES + frame] = value;
      if (value > peak) peak = value;
    }
  }
  for (let index = 0; index < features.length; index++)
    features[index] = (Math.max(features[index]!, peak - 8) + 4) / 4;
  return features;
}
