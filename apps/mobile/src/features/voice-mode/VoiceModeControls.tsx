import type { VoiceModeHost, VoiceModePhase } from "@t3tools/client-runtime/voice-mode";
import {
  normalizeVoiceGatewayUrl,
  type EnvironmentId,
  type ThreadId,
  type VoiceGatewaySettings,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails } from "../../state/threads";
import { voiceModeSupported } from "./nativeVoiceMode";
import {
  registerVoiceModeComposer,
  startVoiceMode,
  submitToVoiceModeComposer,
  voiceModeStore,
} from "./voiceModeController";

const PHASE_LABELS = {
  starting: msg`Starting…`,
  listening: msg({ context: "voice mode" })`Listening…`,
  hearing: msg({ context: "voice mode" })`Listening…`,
  transcribing: msg`Transcribing…`,
  ignored: msg`Too quiet, not sent`,
  working: msg({ context: "voice mode, the agent is busy" })`Working…`,
  speaking: msg({ context: "voice mode, reading a reply aloud" })`Speaking…`,
  attention: msg`Answer on screen`,
  paused: msg({ context: "voice mode" })`Paused`,
  stopped: msg({ context: "voice mode" })`Paused`,
} satisfies Record<VoiceModePhase, string | Msg>;

const subscribeNothing = () => () => {};
const readNothing = () => null;

function useVoiceModeSession(threadId: ThreadId) {
  const current = useSyncExternalStore(voiceModeStore.subscribe, voiceModeStore.get);
  return current?.getSnapshot().threadId === threadId ? current : null;
}

/** Connects the open thread to its conversation; it ends when the thread's screen closes. */
export function VoiceModePresence(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly running: boolean;
  readonly needsAttention: boolean;
  readonly paused: boolean;
}) {
  const { environmentId, threadId, running, needsAttention, paused } = props;
  const session = useVoiceModeSession(threadId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers this screen to the conversation that outlives it
  useEffect(
    () =>
      session?.attachHost({
        submit: (text, options) => submitToVoiceModeComposer(threadId, text, options),
      }),
    [session, threadId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds streamed replies to the conversation without rendering the screen per token
  useEffect(() => {
    if (!session) return;
    return appAtomRegistry.subscribe(
      environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, threadId)),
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
  return null;
}

/** Sits between dictation and Send. */
export function VoiceModeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isNew: boolean;
  readonly settings: VoiceGatewaySettings;
  readonly disabled: boolean;
  readonly large: boolean;
  readonly submit: VoiceModeHost["submit"];
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { threadId } = props;
  const session = useVoiceModeSession(threadId);
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getSnapshot ?? readNothing,
  );
  const turningOff = snapshot?.turningOff ?? false;
  const submit = useEffectEvent(props.submit);
  const settingsRef = useRef(props.settings);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a running conversation reads the settings before each utterance
  useEffect(() => {
    settingsRef.current = props.settings;
  }, [props.settings]);
  const readListening = () => settingsRef.current;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers the mounted composer to a conversation that can outlive it
  useEffect(
    () => registerVoiceModeComposer(threadId, (text, options) => submit(text, options)),
    [threadId],
  );
  if (Platform.OS !== "ios" || !voiceModeSupported) return null;
  const active = session !== null && !turningOff;
  const disabled = turningOff || (!active && props.disabled);
  return (
    <Pressable
      accessibilityLabel={active ? gt`Turn off voice mode` : gt`Turn on voice mode`}
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      className="size-[44px] shrink-0 items-center justify-center active:opacity-70"
      disabled={disabled}
      style={{ opacity: disabled ? 0.4 : 1 }}
      onPress={() => {
        if (session) session.turnOff();
        else if (normalizeVoiceGatewayUrl(props.settings.url) === null)
          navigation.navigate("SettingsVoice");
        else startVoiceMode(props.environmentId, threadId, props.isNew, readListening);
      }}
    >
      <View
        className={cn(
          "items-center justify-center rounded-full",
          props.large ? "size-[44px]" : "size-[30px]",
          active && "bg-primary",
        )}
      >
        <SymbolView
          name={{ ios: "waveform", android: "smartphone" }}
          size={props.large ? 24 : 20}
          tintColorClassName={active ? "accent-primary-foreground" : "accent-icon"}
          type="monochrome"
        />
      </View>
    </Pressable>
  );
}

function LevelDot(props: {
  readonly session: NonNullable<ReturnType<typeof useVoiceModeSession>>;
}) {
  const level = useSyncExternalStore(props.session.subscribeLevel, props.session.getLevel);
  return (
    <View
      className="size-2.5 rounded-full bg-primary"
      style={{ opacity: 0.4 + level * 0.6, transform: [{ scale: 0.8 + level * 0.8 }] }}
    />
  );
}

/** What voice mode is doing, above the text field. */
export function VoiceModeStatus(props: { readonly threadId: ThreadId }) {
  const gt = useGT();
  const m = useMessages();
  const session = useVoiceModeSession(props.threadId);
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getSnapshot ?? readNothing,
  );
  const phase = snapshot?.phase ?? null;
  if (!session || !phase) return null;
  return (
    <View className="min-h-11 min-w-0 flex-row items-center gap-3 px-4">
      <LevelDot session={session} />
      <Text
        accessibilityLabel={gt`Voice mode: ${{ status: m(PHASE_LABELS[phase]) }}`}
        accessibilityLiveRegion="polite"
        className="min-w-0 flex-1 text-sm text-foreground-muted"
        numberOfLines={1}
      >
        {m(PHASE_LABELS[phase])}
      </Text>
      {phase === "speaking" ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-11 justify-center active:opacity-70"
          hitSlop={8}
          onPress={session.interrupt}
        >
          <Text className="text-sm font-t3-medium text-foreground">
            {gt({ context: "verb, stops reading a reply aloud" })`Skip`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
