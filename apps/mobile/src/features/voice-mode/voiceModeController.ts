import {
  detectVoiceTurn,
  speakWithVoiceGateway,
  transcribeWithVoiceGateway,
  VoiceModeSession,
  VoiceModeStore,
  type VoiceModeHost,
} from "@t3tools/client-runtime/voice-mode";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId, ThreadId, VoiceGatewaySettings } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { msg } from "gt-react-native";
import { AppState } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { createNativeVoiceModeMicrophone, createNativeVoiceModePlayer } from "./nativeVoiceMode";

const KEEP_AWAKE_TAG = "voice-mode";
export const voiceModeStore = new VoiceModeStore();

type Submit = VoiceModeHost["submit"];
const composers = new Map<ThreadId, Submit>();
const waiting = new Map<ThreadId, () => void>();

/** The composer is replaced while a question is open, so it registers separately from its screen. */
export function registerVoiceModeComposer(threadId: ThreadId, submit: Submit) {
  composers.set(threadId, submit);
  waiting.get(threadId)?.();
  waiting.delete(threadId);
  return () => {
    if (composers.get(threadId) === submit) composers.delete(threadId);
  };
}

export async function submitToVoiceModeComposer(
  threadId: ThreadId,
  text: string,
  options: Parameters<Submit>[1],
) {
  if (!composers.has(threadId))
    await new Promise<void>((resolve) => waiting.set(threadId, resolve));
  await composers.get(threadId)?.(text, options);
}

export function startVoiceMode(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  isNew: boolean,
  listening: () => Pick<
    VoiceGatewaySettings,
    "pauseMs" | "smartListening" | "sensitivity" | "interruptByTalking"
  >,
) {
  const connection = () => {
    const prepared = Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
    );
    if (!prepared) throw new Error(m(msg("Environment disconnected")));
    return prepared;
  };
  const stop = () => session.stop();
  const background = AppState.addEventListener("change", (state) => {
    if (state === "background") stop();
  });
  const session: VoiceModeSession = new VoiceModeSession({
    threadId,
    newThread: isNew,
    attentionNotice: "The agent needs your answer on screen.",
    microphone: createNativeVoiceModeMicrophone(stop),
    player: createNativeVoiceModePlayer(stop),
    gateway: {
      transcribe: async (samples, signal) =>
        runSpeech(transcribeWithVoiceGateway(connection(), samples), signal),
      speak: async (text, signal) => runSpeech(speakWithVoiceGateway(connection(), text), signal),
      detectTurn: async (samples, signal) =>
        runSpeech(detectVoiceTurn(connection(), samples), signal),
    },
    listening,
    onStopped: (error) => {
      background.remove();
      waiting.delete(threadId);
      voiceModeStore.clear(session);
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
      if (error !== undefined)
        Dialog.alert(m(msg("Voice mode stopped")), errorDisplayMessage(error));
    },
  });
  voiceModeStore.set(session);
  // A locked phone would background the app and end the conversation.
  void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
  void session.run();
}
