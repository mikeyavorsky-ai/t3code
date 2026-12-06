import {
  createTurnCheck,
  pcmLevelDbfs,
  UTTERANCE_PREROLL_MS,
  UtteranceDetector,
  type VoiceModeMicrophone,
  type VoiceModePlayer,
} from "@t3tools/client-runtime/voice-mode";
import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { chooseRecordingMicrophone } from "../speech/browserMicrophones";
import { requestMicrophone } from "../speech/requestMicrophone";
import workletUrl from "./voiceModeWorklet.ts?worker&url";

const SAMPLES_PER_MS = 16;

/** Cuts utterances out of 16 kHz frames. Kept apart from the Web Audio graph that delivers them. */
export function createUtteranceListener(input: {
  readonly onLevel: (level: number) => void;
  readonly onHearing: (hearing: boolean) => void;
  readonly onUtterance: (samples: Float32Array) => void;
  readonly pauseMs: number;
  readonly quietestDbfs: number;
  readonly startVoicedMs?: number | undefined;
  readonly isTurnComplete?: ((samples: Float32Array) => Promise<boolean>) | undefined;
}) {
  const detector = new UtteranceDetector(input.pauseMs, input.quietestDbfs, input.startVoicedMs);
  const checkTurn = createTurnCheck({ detector, isTurnComplete: input.isTurnComplete });
  let frames: Float32Array[] = [];
  const joined = () => {
    const samples = new Float32Array(frames.reduce((total, each) => total + each.length, 0));
    let at = 0;
    for (const each of frames)
      for (const sample of each) samples[at++] = Math.max(-1, Math.min(1, sample));
    return samples;
  };
  const finish = () => {
    const samples = joined();
    frames = [];
    detector.reset();
    input.onUtterance(samples);
  };
  const receive = (frame: Float32Array) => {
    const dbfs = pcmLevelDbfs(frame);
    input.onLevel(Math.max(0, Math.min(1, (dbfs + 60) / 45)));
    frames.push(frame);
    const event = detector.push(dbfs, frame.length / SAMPLES_PER_MS);
    if (event === "started") input.onHearing(true);
    if (event === "discarded") input.onHearing(false);
    if (event === "paused") checkTurn(joined(), finish);
    if (event === "ended") {
      finish();
    } else if (!detector.hearing) {
      // Keep only the lead-in; an open microphone must not accumulate a silent room.
      let kept = frames.reduce((total, each) => total + each.length, 0);
      while (frames[0] && kept - frames[0].length >= (UTTERANCE_PREROLL_MS + 300) * SAMPLES_PER_MS)
        kept -= frames.shift()!.length;
    }
  };
  return Object.assign(receive, {
    /** The utterance in progress, cut short; null when nobody is talking. */
    flush: () => (detector.hearing ? joined() : null),
  });
}

export function createBrowserVoiceModeMicrophone(): VoiceModeMicrophone {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let failure: Error | null = null;
  let fail: ((error: Error) => void) | null = null;
  let receive: ((frame: Float32Array) => void) | null = null;
  const reportFailure = (error: Error) => {
    failure = error;
    fail?.(error);
  };
  const close = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    void context?.close();
    context = undefined;
    receive = null;
  };
  return {
    async open(signal) {
      // Chromium cancels echo and noise by default for a plain audio request.
      stream = await requestMicrophone(await chooseRecordingMicrophone(), signal);
      try {
        for (const track of stream.getTracks())
          track.addEventListener(
            "ended",
            () => reportFailure(new Error(m(msg("The microphone disconnected.")))),
            { once: true },
          );
        context = new AudioContext();
        await context.audioWorklet.addModule(workletUrl);
        signal.throwIfAborted();
        const node = new AudioWorkletNode(context, "t3-voice-mode-capture", { channelCount: 1 });
        node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => receive?.(data);
        node.onprocessorerror = () =>
          reportFailure(new Error(m(msg("Microphone processing failed."))));
        context.createMediaStreamSource(stream).connect(node);
        // The processor emits silence, keeping the graph active without microphone playback.
        node.connect(context.destination);
        await context.resume();
        signal.throwIfAborted();
      } catch (error) {
        close();
        throw error;
      }
    },
    listen: ({ signal, finish: finishSignal, overPlayback, ...utterance }) =>
      new Promise<Float32Array | null>((resolve, reject) => {
        if (failure) return reject(failure);
        if (signal.aborted) return resolve(null);
        if (overPlayback) {
          const track = stream?.getAudioTracks()[0];
          if (track?.getSettings().echoCancellation !== true) return resolve(null);
          overPlayback.onReady();
        }
        const finish = (samples: Float32Array | null) => {
          receive = null;
          fail = null;
          signal.removeEventListener("abort", cancel);
          finishSignal?.removeEventListener("abort", cutShort);
          resolve(samples);
        };
        const cancel = () => finish(null);
        const listener = createUtteranceListener({ ...utterance, onUtterance: finish });
        const cutShort = () => finish(listener.flush());
        if (finishSignal?.aborted) return cutShort();
        signal.addEventListener("abort", cancel, { once: true });
        finishSignal?.addEventListener("abort", cutShort, { once: true });
        fail = (error) => {
          signal.removeEventListener("abort", cancel);
          finishSignal?.removeEventListener("abort", cutShort);
          receive = null;
          reject(error);
        };
        receive = listener;
      }),
    close,
  };
}

export function createBrowserVoiceModePlayer(): VoiceModePlayer {
  // Created by the press that starts voice mode, so autoplay rules allow later replies.
  const context = new AudioContext();
  return {
    async play(wav, signal) {
      const buffer = await context.decodeAudioData(Uint8Array.from(wav).buffer);
      if (signal.aborted) return;
      await context.resume();
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const stop = () => source.stop();
      await new Promise<void>((resolve) => {
        source.addEventListener("ended", () => resolve(), { once: true });
        signal.addEventListener("abort", stop, { once: true });
        source.start();
        if (signal.aborted) stop();
      });
      signal.removeEventListener("abort", stop);
      source.disconnect();
    },
    close: () => context.close(),
  };
}
