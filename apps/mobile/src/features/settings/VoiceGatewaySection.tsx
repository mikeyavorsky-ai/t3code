import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { prepareVoiceTurnModel } from "@t3tools/client-runtime/voice-mode";
import {
  normalizeVoiceGatewayUrl,
  type ServerSettingsPatch,
  type VoiceModeSensitivity,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { usePreparedConnection } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsWriter } from "./useSettingsWriter";

type TextKey = "url" | "transcriptionModel" | "speechModel" | "voice" | "pauseMs";

/** Where one environment sends voice mode's audio. */
function EnvironmentVoiceGateway({ environment }: { environment: EnvironmentPresentation }) {
  const gt = useGT();
  const write = useSettingsWriter();
  const id = environment.environmentId;
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(id));
  const saved = environment.serverConfig?.settings.voiceGateway;
  const [drafts, setDrafts] = useState<Partial<Record<TextKey, string>>>({});
  const prepared = Option.getOrNull(usePreparedConnection(id));
  const [downloading, setDownloading] = useState(false);
  if (!saved) return null;
  const editable = canUpdate && environment.connection.phase === "connected";
  const text = (key: TextKey) => (key === "pauseMs" ? String(saved.pauseMs / 1000) : saved[key]);
  const setSmartListening = async (on: boolean) => {
    if (on && prepared) {
      setDownloading(true);
      const failure = await runSpeech(prepareVoiceTurnModel(prepared)).then(
        () => null,
        (error: unknown) => ({ error }),
      );
      setDownloading(false);
      if (failure) {
        Dialog.alert(gt`Smart listening is off`, errorDisplayMessage(failure.error));
        return;
      }
    }
    await write([], [{ environmentId: id, patch: { voiceGateway: { smartListening: on } } }]);
  };
  const save = (patch: ServerSettingsPatch["voiceGateway"]) =>
    void write([], [{ environmentId: id, patch: { voiceGateway: patch } }]);
  const sensitivities: ReadonlyArray<{
    value: VoiceModeSensitivity;
    label: string;
    description?: string;
  }> = [
    { value: "low", label: gt({ context: "microphone sensitivity" })`Low` },
    {
      value: "medium",
      label: gt({ context: "microphone sensitivity" })`Medium`,
      description: gt`Low and Medium ignore distant voices and anything much quieter than you. High hears everything.`,
    },
    { value: "high", label: gt({ context: "microphone sensitivity" })`High` },
  ];
  const commit = (key: TextKey) => {
    const draft = drafts[key]?.trim();
    setDrafts((current) => {
      const rest = { ...current };
      delete rest[key];
      return rest;
    });
    if (draft === undefined || draft === text(key)) return;
    if (key === "pauseMs") {
      const pauseMs = Math.round(Number(draft.replace(",", ".")) * 1000);
      if (pauseMs >= 500 && pauseMs <= 10_000) save({ pauseMs });
      return;
    }
    if (key !== "url") {
      if (draft) save({ [key]: draft });
      return;
    }
    const url = draft === "" ? "" : normalizeVoiceGatewayUrl(draft);
    if (url === null)
      Dialog.alert(
        gt`Address not saved`,
        gt`Enter an http or https address without a password or query.`,
      );
    else save({ url });
  };
  const field = (key: TextKey, label: string, placeholder?: string) => (
    <View className="gap-1.5">
      <Text className="text-sm font-t3-medium text-foreground-muted">{label}</Text>
      <AppTextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        className="min-h-11 rounded-xl py-2"
        editable={editable}
        keyboardType={key === "url" ? "url" : key === "pauseMs" ? "decimal-pad" : "default"}
        placeholder={placeholder}
        returnKeyType="done"
        value={drafts[key] ?? text(key)}
        onBlur={() => commit(key)}
        onChangeText={(value) => setDrafts((current) => ({ ...current, [key]: value }))}
      />
    </View>
  );
  return (
    <>
      <SettingsSection title={gt`Voice mode on ${{ environment: environment.label }}`}>
        <View className="gap-3 p-4">
          {field("url", gt`Voice gateway address`, "http://127.0.0.1:8000")}
          {saved.url ? (
            <>
              {field("transcriptionModel", gt`Speech-to-text model`)}
              {field("speechModel", gt`Text-to-speech model`)}
              {field("voice", gt({ context: "the speaking voice of text to speech" })`Voice`)}
              {field("pauseMs", gt`Pause before sending, in seconds`)}
            </>
          ) : null}
          <Text className="text-sm text-foreground-muted">
            {gt`The speech server voice mode listens and speaks with, such as Switchboard’s Voice Gateway. This environment calls it, so your phone doesn’t need to reach it. Leave empty to turn voice mode off.`}
          </Text>
        </View>
        {saved.url ? (
          <ListToggleRow
            label={gt`Smart listening`}
            description={
              downloading
                ? gt`Downloading the model…`
                : gt`Sends sooner when you sound finished, and waits out the pause when you don’t. The open source Smart Turn model runs on this environment; turning it on downloads it once (9 MB) from Hugging Face.`
            }
            disabled={!editable || downloading || !prepared}
            value={saved.smartListening}
            onValueChange={(on) => void setSmartListening(on)}
          />
        ) : null}
        {saved.url ? (
          <ListToggleRow
            label={gt`Interrupt by talking`}
            description={gt`Talking over a reply stops it and sends what you say. Needs headphones or a microphone with echo cancellation.`}
            disabled={!editable}
            value={saved.interruptByTalking}
            onValueChange={(interruptByTalking) => save({ interruptByTalking })}
          />
        ) : null}
      </SettingsSection>
      {saved.url ? (
        <SettingsSection title={gt`Microphone sensitivity`}>
          {sensitivities.map(({ value, label, description }, index) => (
            <ListChoiceRow
              key={value}
              label={label}
              description={description}
              separated={index > 0}
              disabled={!editable}
              selected={saved.sensitivity === value}
              onPress={() => save({ sensitivity: value })}
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}

export function VoiceGatewaySections(props: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  if (Platform.OS !== "ios") return null;
  return props.environments.map((environment) => (
    <EnvironmentVoiceGateway key={environment.environmentId} environment={environment} />
  ));
}
