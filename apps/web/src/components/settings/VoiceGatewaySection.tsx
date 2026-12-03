import {
  normalizeVoiceGatewayUrl,
  VOICE_MODE_PAUSE_CHOICES_MS,
  type VoiceGatewaySettings,
  type VoiceModeSensitivity,
} from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";

import {
  prepareVoiceTurnModel,
  speakWithVoiceGateway,
  transcribeWithVoiceGateway,
} from "@t3tools/client-runtime/voice-mode";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as Option from "effect/Option";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Checks both directions the way voice mode uses them: text to speech, then back to text. */
function GatewayTest() {
  const gt = useGT();
  const scope = useOptionalSettingsScope();
  const prepared = Option.getOrNull(usePreparedConnection(scope?.target?.environmentId ?? null));
  const [state, setState] = useState<{ busy: boolean; result: string | null }>({
    busy: false,
    result: null,
  });
  const run = async () => {
    if (!prepared) return;
    setState({ busy: true, result: null });
    const context = new AudioContext({ sampleRate: 16_000 });
    try {
      const wav = await runEnvironmentSpeech(
        speakWithVoiceGateway(prepared, "The voice gateway is working."),
      );
      const audio = await context.decodeAudioData(Uint8Array.from(wav).buffer);
      const text = await runEnvironmentSpeech(
        transcribeWithVoiceGateway(prepared, audio.getChannelData(0)),
      );
      setState({ busy: false, result: gt`Heard “${{ text }}”` });
    } catch (error) {
      setState({ busy: false, result: errorDisplayMessage(error) });
    }
    void context.close();
  };
  return (
    <SettingsRow
      title={gt`Test voice gateway`}
      description={
        state.result ??
        gt`Asks the gateway to speak a sentence and transcribe it back. Nothing is recorded.`
      }
      control={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!prepared || state.busy}
          onClick={() => void run()}
        >
          {state.busy ? gt`Testing…` : gt({ context: "verb, test a server" })`Test`}
        </Button>
      }
    />
  );
}

/** How voice mode decides someone has finished talking. */
function ListeningRows({
  saved,
  disabled,
  save,
}: {
  saved: VoiceGatewaySettings;
  disabled: boolean;
  save: (patch: Partial<VoiceGatewaySettings>) => void;
}) {
  const gt = useGT();
  const scope = useOptionalSettingsScope();
  const prepared = Option.getOrNull(usePreparedConnection(scope?.target?.environmentId ?? null));
  const [status, setStatus] = useState<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null,
  });
  const seconds = (pauseMs: number) =>
    gt`${plural(
      { seconds: pauseMs / 1000 },
      {
        one: part`${{ seconds: pauseMs / 1000 }} second`,
        other: part`${{ seconds: pauseMs / 1000 }} seconds`,
      },
    )}`;
  const setSmartListening = async (on: boolean) => {
    setStatus({ busy: on, error: null });
    if (on && prepared) {
      try {
        await runEnvironmentSpeech(prepareVoiceTurnModel(prepared));
      } catch (error) {
        setStatus({ busy: false, error: errorDisplayMessage(error) });
        return;
      }
    }
    save({ smartListening: on });
    setStatus({ busy: false, error: null });
  };
  const sensitivities = {
    low: gt({ context: "microphone sensitivity" })`Low`,
    medium: gt({ context: "microphone sensitivity" })`Medium`,
    high: gt({ context: "microphone sensitivity" })`High`,
  } satisfies Record<VoiceModeSensitivity, string>;
  const choices: ReadonlyArray<number> = VOICE_MODE_PAUSE_CHOICES_MS;
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["voiceGateway"]}
        title={gt`Microphone sensitivity`}
        description={gt`Low and Medium ignore distant voices and anything much quieter than you. High hears everything.`}
        control={
          <Select
            value={saved.sensitivity}
            disabled={disabled}
            onValueChange={(sensitivity) => {
              if (sensitivity) save({ sensitivity });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Microphone sensitivity`}>
              <SelectValue>{sensitivities[saved.sensitivity]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="low">{sensitivities.low}</SelectItem>
              <SelectItem value="medium">{sensitivities.medium}</SelectItem>
              <SelectItem value="high">{sensitivities.high}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["voiceGateway"]}
        title={gt`Pause before sending`}
        description={gt`How long you can stop talking before what you said is sent.`}
        control={
          <Select
            value={String(saved.pauseMs)}
            disabled={disabled}
            onValueChange={(value) => {
              if (value) save({ pauseMs: Number(value) });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Pause before sending`}>
              <SelectValue>{seconds(saved.pauseMs)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {choices.map((pauseMs) => (
                <SelectItem key={pauseMs} value={String(pauseMs)}>
                  {seconds(pauseMs)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["voiceGateway"]}
        title={gt`Smart listening`}
        description={
          status.error ??
          (status.busy
            ? gt`Downloading the model…`
            : gt`Sends sooner when you sound finished, and waits out the pause when you don’t. The open source Smart Turn model runs on this environment; turning it on downloads it once (9 MB) from Hugging Face.`)
        }
        control={
          <Switch
            aria-label={gt`Smart listening`}
            checked={saved.smartListening}
            disabled={disabled || status.busy || !prepared}
            onCheckedChange={(on) => void setSmartListening(on)}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["voiceGateway"]}
        title={gt`Interrupt by talking`}
        description={gt`Talking over a reply stops it and sends what you say. Needs headphones or a microphone with echo cancellation.`}
        control={
          <Switch
            aria-label={gt`Interrupt by talking`}
            checked={saved.interruptByTalking}
            disabled={disabled}
            onCheckedChange={(interruptByTalking) => save({ interruptByTalking })}
          />
        }
      />
    </>
  );
}

export function VoiceGatewaySection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const scope = useOptionalSettingsScope();
  const saved = useScopedSettings((settings) => settings.voiceGateway);
  const update = useUpdateScopedSettings();
  const [invalid, setInvalid] = useState(false);
  const disabled = scope === null || scope.connectedEnvironments.length === 0;

  const save = (patch: Partial<VoiceGatewaySettings>) => update({ voiceGateway: patch });
  const field = (key: "transcriptionModel" | "speechModel" | "voice", title: string) => (
    <SettingsRow
      serverScoped
      settingKeys={["voiceGateway"]}
      title={title}
      control={
        <Input
          key={saved[key]}
          defaultValue={saved[key]}
          aria-label={title}
          disabled={disabled}
          className="@min-[32rem]/settings-row:w-72"
          onBlur={(event) => {
            const next = event.target.value.trim();
            if (next && next !== saved[key]) save({ [key]: next });
            else event.target.value = saved[key];
          }}
        />
      }
    />
  );

  return (
    <SettingsSection id={setting("voice-gateway").id} title={gt`Voice mode`}>
      <SettingsRow
        serverScoped
        settingKeys={["voiceGateway"]}
        title={gt`Voice gateway`}
        description={
          invalid
            ? gt`Enter an http or https address without a password or query.`
            : gt`The speech server voice mode listens and speaks with, such as Switchboard’s Voice Gateway. This environment calls it, so your phone doesn’t need to reach it. Leave empty to turn voice mode off.`
        }
        control={
          <Input
            key={saved.url}
            defaultValue={saved.url}
            placeholder="http://127.0.0.1:8000"
            aria-label={gt`Voice gateway address`}
            aria-invalid={invalid || undefined}
            disabled={disabled}
            className="@min-[32rem]/settings-row:w-72"
            onBlur={(event) => {
              const next = event.target.value.trim();
              const url = next === "" ? "" : normalizeVoiceGatewayUrl(next);
              setInvalid(url === null);
              if (url !== null && url !== saved.url) save({ url });
            }}
          />
        }
      />
      {saved.url ? (
        <>
          {field("transcriptionModel", gt`Speech-to-text model`)}
          {field("speechModel", gt`Text-to-speech model`)}
          {field("voice", gt({ context: "the speaking voice of text to speech" })`Voice`)}
          <ListeningRows saved={saved} disabled={disabled} save={save} />
          <GatewayTest key={saved.url} />
        </>
      ) : null}
    </SettingsSection>
  );
}
