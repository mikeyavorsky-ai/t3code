import { expect, it } from "vite-plus/test";

import { recordedUtterance, recordingSoFar } from "./recordedUtterance";

it("keeps a lead-in, drops the silence before it, and tolerates a trailing byte", () => {
  const pcm = new Int16Array(16_000).fill(16_384);
  const bytes = new Uint8Array(pcm.byteLength + 1);
  bytes.set(new Uint8Array(pcm.buffer));
  const samples = recordedUtterance(bytes, 900);
  expect(samples.length).toBe(16_000 - 500 * 16);
  expect(samples[0]).toBe(0.5);
  expect(recordedUtterance(bytes, 0).length).toBe(16_000);
  expect(recordedUtterance(bytes, 60_000).length).toBe(0);
});

it("reads a WAV file whose header is not finished", () => {
  const wav = new Uint8Array(12 + 8 + 16 + 8 + 4 + 8 + 6);
  const view = new DataView(wav.buffer);
  const tag = (at: number, text: string) =>
    wav.set(
      [...text].map((each) => each.charCodeAt(0)),
      at,
    );
  tag(0, "RIFF");
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  // The recorder pads its header so audio starts on a page boundary.
  tag(36, "FLLR");
  view.setUint32(40, 4, true);
  tag(48, "data");
  view.setUint32(52, 0, true);
  wav.set([1, 2, 3, 4, 5, 6], 56);
  expect([...recordingSoFar(wav)!]).toEqual([1, 2, 3, 4, 5, 6]);
  expect(recordingSoFar(wav.subarray(0, 40))).toBeNull();
  expect(recordingSoFar(new Uint8Array(0))).toBeNull();
});
