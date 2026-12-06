import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  detectVoiceTurn,
  speakWithVoiceGateway,
  transcribeWithVoiceGateway,
  VoiceModeSession,
  VoiceModeStore,
  type VoiceModeHost,
} from "@t3tools/client-runtime/voice-mode";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  normalizeVoiceGatewayUrl,
  VOICE_GATEWAY_DEFAULTS,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect, useSyncExternalStore } from "react";

import { toastManager } from "../components/ui/toast";
import { useStableCallback } from "../hooks/useStableCallback";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { readEnvironment, useEnvironment } from "../state/environments";
import { readPreparedConnection, usePreparedConnection } from "../state/session";
import { environmentThreadDetails } from "../state/threads";
import { createBrowserVoiceModeMicrophone, createBrowserVoiceModePlayer } from "./browserVoiceMode";

const store = new VoiceModeStore();
const subscribeNothing = () => () => {};
const readNothing = () => null;

function startVoiceMode(environmentId: EnvironmentId, threadId: ThreadId, newThread: boolean) {
  const connection = () => {
    const prepared = readPreparedConnection(environmentId);
    if (!prepared) throw new Error(m(msg("Environment disconnected")));
    return prepared;
  };
  const session = new VoiceModeSession({
    threadId,
    newThread,
    attentionNotice: "The agent needs your answer on screen.",
    microphone: createBrowserVoiceModeMicrophone(),
    player: createBrowserVoiceModePlayer(),
    gateway: {
      transcribe: async (samples, signal) =>
        runEnvironmentSpeech(transcribeWithVoiceGateway(connection(), samples), { signal }),
      speak: async (text, signal) =>
        runEnvironmentSpeech(speakWithVoiceGateway(connection(), text), { signal }),
      detectTurn: async (samples, signal) =>
        runEnvironmentSpeech(detectVoiceTurn(connection(), samples), { signal }),
    },
    listening: () =>
      readEnvironment(environmentId)?.serverConfig?.settings.voiceGateway ?? VOICE_GATEWAY_DEFAULTS,
    onStopped: (error) => {
      store.clear(session);
      if (error === undefined) return;
      toastManager.add({
        type: "error",
        title: m(msg("Voice mode stopped")),
        description: errorDisplayMessage(error),
      });
    },
  });
  store.set(session);
  void session.run();
}

/** One thread's hands-free conversation, as its composer sees it. */
export function useVoiceMode(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly newThread: boolean;
  readonly running: boolean;
  readonly needsAttention: boolean;
  readonly paused: boolean;
  /** False while this composer stays mounted out of sight. */
  readonly presented: boolean;
  readonly submit: VoiceModeHost["submit"];
}) {
  const navigate = useNavigate();
  const { environmentId, threadId, running, needsAttention, paused, presented } = input;
  const current = useSyncExternalStore(store.subscribe, store.get);
  const session =
    presented && threadId !== null && current?.getSnapshot().threadId === threadId ? current : null;
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getSnapshot ?? readNothing,
  );
  const phase = snapshot?.phase ?? null;
  const turningOff = snapshot?.turningOff ?? false;
  const gatewayUrl = useEnvironment(environmentId)?.serverConfig?.settings.voiceGateway.url ?? "";
  const connected = Option.isSome(usePreparedConnection(environmentId));
  const submit = useStableCallback(input.submit);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers this composer to the conversation that outlives it
  useEffect(() => session?.attachHost({ submit }), [session, submit]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds streamed replies to the conversation without rendering the composer per token
  useEffect(() => {
    if (!session || threadId === null) return;
    const atom = environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, threadId));
    return appAtomRegistry.subscribe(
      atom,
      (thread) =>
        session.observe({
          messages:
            thread?.projection.messages.map((message) => ({
              id: message.id,
              role: message.role,
              text: message.text,
              streaming: message.streaming,
              createdAt: message.createdAt.epochMilliseconds,
            })) ?? null,
          running,
          needsAttention,
          paused,
        }),
      { immediate: true },
    );
  }, [session, environmentId, threadId, running, needsAttention, paused]);

  return {
    phase,
    session,
    turningOff,
    connected,
    toggle: () => {
      if (session) return session.turnOff();
      if (threadId === null) return;
      if (normalizeVoiceGatewayUrl(gatewayUrl) === null) {
        void navigate({ to: "/settings/voice", hash: "voice-gateway" });
        return;
      }
      startVoiceMode(environmentId, threadId, input.newThread);
    },
  };
}
