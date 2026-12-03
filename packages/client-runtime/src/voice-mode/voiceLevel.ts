import type { VoiceModeSensitivity } from "@t3tools/contracts";

import { pcmLevelDbfs } from "./utteranceDetector.ts";

const FRAME_SAMPLES = 800;
/** Frames ignored at the loud end, so a click or knock does not stand for a voice. */
const LOUDEST_FRAMES_SKIPPED = 5;
const REMEMBERED = 5;

/** `quietestDbfs` is always silence; `belowVoiceDb` is how far under the usual voice still counts. */
export const VOICE_MODE_SENSITIVITY = {
  low: { quietestDbfs: -34, belowVoiceDb: 9 },
  medium: { quietestDbfs: -42, belowVoiceDb: 12 },
  high: { quietestDbfs: -50, belowVoiceDb: Number.POSITIVE_INFINITY },
} satisfies Record<VoiceModeSensitivity, { quietestDbfs: number; belowVoiceDb: number }>;

/** How loud the voice in 16 kHz audio is, whatever silence surrounds it. */
export function utteranceLevelDbfs(samples: Float32Array): number {
  const levels: number[] = [];
  for (let at = 0; at < samples.length; at += FRAME_SAMPLES)
    levels.push(pcmLevelDbfs(samples.subarray(at, at + FRAME_SAMPLES)));
  levels.sort((a, b) => b - a);
  return levels[Math.min(LOUDEST_FRAMES_SKIPPED, levels.length - 1)] ?? -100;
}

/** Learns how loud someone usually is in one conversation; nothing is ignored until it has. */
export class UsualVoiceLevel {
  private recent: number[] = [];
  private microphone: string | null = null;

  get dbfs(): number | null {
    return [...this.recent].sort((a, b) => a - b)[Math.floor(this.recent.length / 2)] ?? null;
  }

  tooQuiet(dbfs: number, belowVoiceDb: number): boolean {
    const usual = this.dbfs;
    return usual !== null && dbfs < usual - belowVoiceDb;
  }

  /** Another microphone hears the same voice at another level, so learn it again. */
  use(microphone: string) {
    if (microphone === this.microphone) return;
    if (this.microphone !== null) this.recent = [];
    this.microphone = microphone;
  }

  heard(dbfs: number) {
    this.recent = [...this.recent, dbfs].slice(-REMEMBERED);
  }
}
