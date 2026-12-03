import { expect, it } from "vite-plus/test";

import { TURN_FRAMES, TURN_MELS, TURN_SAMPLES, turnLogMel } from "./logMel.ts";

const tone = (samples: number, hz: number) =>
  Float32Array.from(
    { length: samples },
    (_, at) => 0.5 * Math.sin((2 * Math.PI * hz * at) / 16_000),
  );

const loudestMel = (features: Float32Array, frame: number) => {
  let best = 0;
  for (let mel = 1; mel < TURN_MELS; mel++)
    if (features[mel * TURN_FRAMES + frame]! > features[best * TURN_FRAMES + frame]!) best = mel;
  return best;
};

// Band numbers from transformers' WhisperFeatureExtractor(chunk_length=8) on the same tones.
it.each([
  [440, 11],
  [1000, 26],
  [4000, 62],
])("puts a %i Hz tone in Whisper's band %i", (hz, band) => {
  const features = turnLogMel(tone(TURN_SAMPLES, hz));
  expect(features.length).toBe(TURN_MELS * TURN_FRAMES);
  expect(loudestMel(features, 400)).toBe(band);
});

it("pads short recordings in front and keeps the end of long ones", () => {
  const short = turnLogMel(tone(16_000, 440));
  expect(
    Math.max(...Array.from({ length: TURN_MELS }, (_, mel) => short[mel * TURN_FRAMES + 100]!)),
  ).toBe(Math.min(...short));
  expect(loudestMel(short, 750)).toBe(11);
  const long = new Float32Array(TURN_SAMPLES + 16_000);
  long.set(tone(16_000, 4000));
  long.set(tone(TURN_SAMPLES, 440), 16_000);
  expect(turnLogMel(long)).toEqual(turnLogMel(tone(TURN_SAMPLES, 440)));
});
