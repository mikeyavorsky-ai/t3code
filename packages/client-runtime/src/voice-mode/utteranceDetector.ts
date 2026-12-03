const MIN_VOICED_MS = 250;
/** Speech this long starts an utterance. */
const START_VOICED_MS = 150;
const MAX_UTTERANCE_MS = 60_000;
/** Long enough to be a pause, short enough that asking whether it ends the turn feels instant. */
const TURN_CHECK_MS = 500;
/** Audio kept from before speech was detected, so a soft first syllable survives. */
export const UTTERANCE_PREROLL_MS = 400;

/** `paused` fires once per pause: the moment to ask whether the speaker has finished. */
export type UtteranceEvent = "none" | "started" | "paused" | "ended" | "discarded";

/** Finds one spoken utterance in a stream of microphone levels (dBFS), tracking the room's noise. */
export class UtteranceDetector {
  private floor = -55;
  private elapsed = 0;
  private voiced = 0;
  private silence = 0;
  private startedAt: number | null = null;
  private pauses = 0;
  private readonly pauseMs: number;
  private readonly quietestDbfs: number;
  private readonly startVoicedMs: number;

  /** Nothing below `quietestDbfs` counts as speech, however quiet the room. */
  constructor(pauseMs: number, quietestDbfs: number, startVoicedMs = START_VOICED_MS) {
    this.pauseMs = pauseMs;
    this.quietestDbfs = quietestDbfs;
    this.startVoicedMs = startVoicedMs;
  }

  /** Changes whenever someone starts or stops talking, so a late answer can be recognized. */
  get pause(): number {
    return this.pauses;
  }

  /** Milliseconds into the stream where the current utterance was first heard. */
  get speechStartMs(): number | null {
    return this.startedAt;
  }

  get hearing(): boolean {
    return this.startedAt !== null;
  }

  push(dbfs: number, durationMs: number): UtteranceEvent {
    const db = Number.isFinite(dbfs) ? Math.max(-100, Math.min(0, dbfs)) : -100;
    this.elapsed += durationMs;
    const threshold = Math.max(this.quietestDbfs, Math.min(-20, this.floor + 12));
    const active = db > (this.hearing ? threshold - 3 : threshold);
    // Follow a quieter room quickly and a louder one slowly, so speech never becomes the floor.
    const rate = db < this.floor ? 0.3 : this.hearing ? 0.002 : active ? 0.01 : 0.05;
    this.floor += (db - this.floor) * Math.min(1, rate * (durationMs / 50));

    if (this.startedAt === null) {
      this.voiced = active ? this.voiced + durationMs : Math.max(0, this.voiced - durationMs / 2);
      if (this.voiced < this.startVoicedMs) return "none";
      this.startedAt = Math.max(0, this.elapsed - this.voiced);
      this.silence = 0;
      return "started";
    }
    const before = this.silence;
    if (active) {
      this.voiced += durationMs;
      this.silence = 0;
      if (before > 0) this.pauses++;
    } else {
      this.silence += durationMs;
    }
    if (this.silence < this.pauseMs && this.elapsed - this.startedAt < MAX_UTTERANCE_MS)
      return before < TURN_CHECK_MS && this.silence >= TURN_CHECK_MS && this.voiced >= MIN_VOICED_MS
        ? "paused"
        : "none";
    const spoke = this.voiced >= MIN_VOICED_MS;
    if (!spoke) this.reset();
    return spoke ? "ended" : "discarded";
  }

  /** Starts over for the next utterance, keeping what it learned about the room. */
  reset() {
    this.elapsed = 0;
    this.voiced = 0;
    this.silence = 0;
    this.startedAt = null;
    this.pauses++;
  }
}

export function pcmLevelDbfs(samples: Float32Array): number {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  return samples.length === 0 ? -100 : 10 * Math.log10(Math.max(1e-10, energy / samples.length));
}

/** The last eight seconds: all the end-of-turn model looks at. */
const TURN_SAMPLES = 8 * 16_000;

/**
 * Asks whether a pause ends the turn. Without an answer, or once someone talks again, the plain
 * pause decides.
 */
export function createTurnCheck(input: {
  readonly detector: UtteranceDetector;
  readonly isTurnComplete: ((samples: Float32Array) => Promise<boolean>) | undefined;
}) {
  return (samples: Float32Array, onComplete: () => void) => {
    const { detector, isTurnComplete } = input;
    if (!isTurnComplete || samples.length === 0) return;
    const { pause } = detector;
    void isTurnComplete(samples.slice(-TURN_SAMPLES)).then(
      (complete) => {
        if (complete && detector.hearing && detector.pause === pause) onComplete();
      },
      () => {},
    );
  };
}
