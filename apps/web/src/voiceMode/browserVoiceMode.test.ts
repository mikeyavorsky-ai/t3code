import { expect, it, vi } from "vite-plus/test";

import { createUtteranceListener } from "./browserVoiceMode";

vi.mock("./voiceModeWorklet.ts?worker&url", () => ({ default: "worklet.js" }));

const FRAME = 800;
const frame = (amplitude: number) =>
  Float32Array.from({ length: FRAME }, (_, at) => amplitude * Math.sin(at / 4));

it("cuts one utterance with its lead-in out of an open microphone", () => {
  const utterances: Float32Array[] = [];
  const hearing: boolean[] = [];
  const listen = createUtteranceListener({
    onLevel: () => {},
    onHearing: (value) => hearing.push(value),
    onUtterance: (samples) => utterances.push(samples),
    pauseMs: 900,
    quietestDbfs: -42,
  });
  for (let at = 0; at < 400; at++) listen(frame(0.0005));
  // Louder than full scale: the server rejects samples outside -1..1.
  for (let at = 0; at < 20; at++) listen(frame(1.2));
  for (let at = 0; at < 20; at++) listen(frame(0.0005));

  expect(hearing).toEqual([true]);
  expect(utterances).toHaveLength(1);
  const samples = utterances[0]!;
  // One second of speech, the pause that ended it, and a fraction of the 20 silent seconds before.
  expect(samples.length / 16_000).toBeGreaterThan(1.9 + 0.3);
  expect(samples.length / 16_000).toBeLessThan(1.9 + 1);
  const loudest = samples.reduce((peak, each) => Math.max(peak, Math.abs(each)), 0);
  expect(loudest).toBe(1);
  expect(samples.slice(0, FRAME * 4).every((each) => Math.abs(each) < 0.001)).toBe(true);
});

/** Lets an already settled answer reach its handlers. */
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
};

function speaker(isTurnComplete: (samples: Float32Array) => Promise<boolean>) {
  const utterances: Float32Array[] = [];
  const listen = createUtteranceListener({
    onLevel: () => {},
    onHearing: () => {},
    onUtterance: (samples) => utterances.push(samples),
    pauseMs: 2_000,
    quietestDbfs: -42,
    isTurnComplete,
  });
  const feed = (amplitude: number, ms: number) => {
    for (let at = 0; at < ms; at += 50) listen(frame(amplitude));
  };
  feed(0.0005, 2_000);
  feed(0.3, 1_000);
  return { utterances, feed };
}

it("sends after half a second when the words sound finished", async () => {
  const asked: number[] = [];
  const { utterances, feed } = speaker(async (samples) => {
    asked.push(samples.length);
    return true;
  });
  feed(0.0005, 600);
  await settle();
  expect(asked).toHaveLength(1);
  expect(utterances).toHaveLength(1);
});

it("waits out the pause for an unfinished thought, a failed check, or a late answer", async () => {
  for (const answer of [async () => false, () => Promise.reject(new Error("offline"))]) {
    const { utterances, feed } = speaker(answer);
    feed(0.0005, 1_900);
    await settle();
    expect(utterances).toHaveLength(0);
    feed(0.0005, 100);
    expect(utterances).toHaveLength(1);
  }
  const late = Promise.withResolvers<boolean>();
  const { utterances, feed } = speaker(() => late.promise);
  feed(0.0005, 600);
  feed(0.3, 300);
  late.resolve(true);
  await settle();
  expect(utterances).toHaveLength(0);
});

it("hands over an utterance cut short, and nothing when nobody is talking", () => {
  const listen = createUtteranceListener({
    onLevel: () => {},
    onHearing: () => {},
    onUtterance: () => {},
    pauseMs: 900,
    quietestDbfs: -42,
  });
  for (let at = 0; at < 40; at++) listen(frame(0.0005));
  expect(listen.flush()).toBeNull();
  for (let at = 0; at < 10; at++) listen(frame(0.5));
  expect(listen.flush()?.length).toBeGreaterThan(FRAME * 10);
});
