import {
  createTurnCheck,
  UtteranceDetector,
  type VoiceModeMicrophone,
  type VoiceModePlayer,
} from "@t3tools/client-runtime/voice-mode";
import { requireOptionalNativeModule } from "expo";
import {
  AudioModule,
  AudioQuality,
  createAudioPlayer,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  type RecordingStatus,
} from "expo-audio";
import { File, Paths } from "expo-file-system";
import { msg } from "gt-react-native";
import { AsyncResult } from "effect/reactivity";

import { m } from "../../i18n/messages";
import {
  acquireAudioSession,
  activateAudioSession,
  disposeAudioPlayer,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import { preferredMicrophoneInput } from "../../lib/microphonePriority";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { createLazyVoiceRecorder } from "../voice-input/lazyVoiceRecorder";
import { deviceMicrophoneOrder } from "../voice-input/VoiceInputProvider";
import { recordedUtterance, recordingSoFar } from "./recordedUtterance";

const POLL_MS = 80;
const EMPTY = new Uint8Array(0);
/** A silent recording is restarted so waiting quietly does not grow a file. */
const MAX_SILENT_MS = 30_000;
/** The recorder may not report recording right after it starts. */
const START_GRACE_MS = 1_500;
const MAX_RECORDING_SECONDS = 120;

/** Plain PCM, so an utterance can be judged while it is still being recorded. */
const VOICE_MODE_RECORDING_OPTIONS = {
  extension: ".wav",
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 256_000,
  isMeteringEnabled: true,
  outputFormat: IOSOutputFormat.LINEARPCM,
  audioQuality: AudioQuality.MAX,
  linearPCMBitDepth: 16 as const,
  linearPCMIsBigEndian: false,
  linearPCMIsFloat: false,
};

const native = requireOptionalNativeModule<{
  decodeRecording?: (uri: string) => Promise<Uint8Array>;
  /** Resolves with whether the microphone will not hear what this app plays. */
  isolateMicrophone?: (on: boolean) => Promise<boolean>;
}>("T3VoiceTranscription");

export const voiceModeSupported = native?.decodeRecording !== undefined;

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

function microphoneOrder() {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  return deviceMicrophoneOrder(
    AsyncResult.isSuccess(preferences) ? preferences.value.microphones : undefined,
  );
}

/** The recording that replies play alongside, while someone may interrupt them. */
let playingUnder: ReturnType<typeof acquireAudioSession> | null = null;

/** Another recording or video needs the audio session; `onTaken` ends the conversation. */
export function createNativeVoiceModeMicrophone(onTaken: () => void): VoiceModeMicrophone {
  let failure: string | null = null;
  const recorder = createLazyVoiceRecorder({
    getDestination: () => "environment",
    create: () => new AudioModule.AudioRecorder(VOICE_MODE_RECORDING_OPTIONS),
    onStatus: (status: RecordingStatus) => {
      if (status.hasError || status.mediaServicesDidReset === true)
        failure = status.error ?? m(msg("Microphone processing failed."));
    },
    selectInput: (inputs) => preferredMicrophoneInput(inputs, microphoneOrder()),
  });

  /** One recording: an utterance, or null when it only held silence. */
  const record = async (
    token: ReturnType<typeof acquireAudioSession>,
    {
      signal: cancelled,
      finish,
      onLevel,
      onHearing,
      onMicrophone,
      pauseMs,
      quietestDbfs,
      startVoicedMs,
      overPlayback,
      isTurnComplete,
    }: Parameters<VoiceModeMicrophone["listen"]>[0],
  ): Promise<Float32Array | null> => {
    const signal = finish ? AbortSignal.any([cancelled, finish]) : cancelled;
    const detector = new UtteranceDetector(pauseMs, quietestDbfs, startVoicedMs);
    const checkTurn = createTurnCheck({ detector, isTurnComplete });
    let heard = false;
    let turnComplete = false;
    let uri: string | null = null;
    try {
      const builtInMicFirst = microphoneOrder()[0]?.kind === "builtIn";
      const owned = await activateAudioSession(token, {
        allowBluetoothRecording: !builtInMicFirst,
      });
      if (!owned || signal.aborted) return null;
      // Asked for before recording starts; only a running recording tells whether it was granted.
      if (overPlayback) await native?.isolateMicrophone?.(true);
      await recorder.prepareToRecordAsync(signal).catch((cause: unknown) => {
        throw new Error(m(msg("Could not start the microphone.")), { cause });
      });
      if (signal.aborted) return null;
      recorder.record({ forDuration: MAX_RECORDING_SECONDS });
      void recorder.currentInputUid().then((uid) => uid !== null && onMicrophone?.(uid));
      if (overPlayback) {
        if ((await native?.isolateMicrophone?.(true)) !== true || signal.aborted) return null;
        playingUnder = token;
        overPlayback.onReady();
      }
      const startedAt = Date.now();
      let measuredMs = 0;
      while (!signal.aborted && !heard) {
        await wait(POLL_MS, signal);
        if (failure) throw new Error(failure);
        const status = recorder.getStatus();
        if (!status) break;
        if (!status.isRecording) {
          // A call or alarm paused the recorder; keep what was said, or try again.
          if (measuredMs === 0) {
            if (Date.now() - startedAt < START_GRACE_MS) continue;
            throw new Error(m(msg("The microphone stopped.")));
          }
          heard = detector.hearing;
          break;
        }
        const elapsed = status.durationMillis - measuredMs;
        if (elapsed <= 0) continue;
        measuredMs = status.durationMillis;
        const dbfs = status.metering ?? -100;
        onLevel(Math.max(0, Math.min(1, (dbfs + 60) / 45)));
        const event = detector.push(dbfs, elapsed);
        if (event === "started") onHearing(true);
        if (event === "discarded") {
          onHearing(false);
          break;
        }
        if (event === "paused" && recorder.uri !== null) {
          const pcm = recordingSoFar(await new File(recorder.uri).bytes().catch(() => EMPTY));
          if (pcm)
            checkTurn(recordedUtterance(pcm, detector.speechStartMs ?? 0), () => {
              turnComplete = true;
            });
        }
        heard = event === "ended" || (turnComplete && detector.hearing);
        if (!heard && !detector.hearing && measuredMs > MAX_SILENT_MS) break;
      }
      // Cut short: keep what was said so far.
      if (finish?.aborted && !cancelled.aborted) heard = detector.hearing;
    } finally {
      await recorder.stop().catch(() => {});
      uri = recorder.uri;
    }
    try {
      if (!heard || uri === null || !native?.decodeRecording) return null;
      return recordedUtterance(await native.decodeRecording(uri), detector.speechStartMs ?? 0);
    } finally {
      if (uri !== null) {
        const file = new File(uri);
        if (file.exists) file.delete();
      }
    }
  };

  return {
    async open() {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted)
        throw new Error(m(msg("Allow microphone access in Settings to use voice mode.")));
    },
    async listen(input) {
      // Held across recordings: releasing it would cut off a reply playing meanwhile.
      const token = acquireAudioSession("recording", onTaken);
      try {
        while (!input.signal.aborted && !input.finish?.aborted) {
          const samples = await record(token, input);
          if (samples && samples.length > 0) return samples;
          if (input.overPlayback && playingUnder !== token) return null;
        }
        return null;
      } finally {
        if (playingUnder === token) playingUnder = null;
        if (input.overPlayback) await native?.isolateMicrophone?.(false).catch(() => false);
        await releaseAudioSession(token).catch(() => {});
      }
    },
    close: () => recorder.release(),
  };
}

export function createNativeVoiceModePlayer(onTaken: () => void): VoiceModePlayer {
  return {
    async play(wav, signal) {
      const file = new File(Paths.cache, `t3-voice-mode-${uuidv4()}.wav`);
      file.create();
      file.write(wav);
      const player = createAudioPlayer(file.uri, { updateInterval: 100 });
      const token = playingUnder ? null : acquireAudioSession("playback", onTaken);
      try {
        if (token && (!isAudioSessionOwner(token) || !(await activateAudioSession(token)))) return;
        await new Promise<void>((resolve, reject) => {
          const finish = () => {
            subscription.remove();
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const subscription = player.addListener("playbackStatusUpdate", (status) => {
            if (status.error) {
              subscription.remove();
              signal.removeEventListener("abort", finish);
              reject(new Error(m(msg("The reply couldn’t be played."))));
            } else if (status.didJustFinish) finish();
          });
          signal.addEventListener("abort", finish, { once: true });
          if (signal.aborted) return finish();
          player.play();
        });
      } finally {
        disposeAudioPlayer(player);
        if (token) await releaseAudioSession(token).catch(() => {});
        if (file.exists) file.delete();
      }
    },
    close: () => {},
  };
}
