import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedString } from "./baseSchemas.ts";

/**
 * The speech server voice mode uses, such as Switchboard's Voice Gateway: anything serving
 * OpenAI-style `/v1/audio/transcriptions` and `/v1/audio/speech`. An empty URL turns it off.
 */
export const VOICE_GATEWAY_DEFAULTS = {
  url: "",
  transcriptionModel: "mlx-community/parakeet-tdt-0.6b-v3",
  speechModel: "mlx-community/Kokoro-82M-bf16",
  voice: "af_heart",
  pauseMs: 2000,
  smartListening: false,
  sensitivity: "medium",
  interruptByTalking: true,
} as const;

/** How long someone may stop talking before voice mode sends what they said. */
export const VoiceModePauseMs = Schema.Int.check(
  Schema.isBetween({ minimum: 500, maximum: 10_000 }),
);
/** How quiet or distant a voice may be before voice mode ignores it. */
export const VoiceModeSensitivity = Schema.Literals(["low", "medium", "high"]);
export type VoiceModeSensitivity = typeof VoiceModeSensitivity.Type;

export const VOICE_MODE_PAUSE_CHOICES_MS = [1000, 1500, 2000, 2500, 3000, 4000, 5000] as const;

const field = (fallback: string) =>
  TrimmedString.check(Schema.isMaxLength(512)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(fallback)),
  );

export const VoiceGatewaySettings = Schema.Struct({
  url: field(VOICE_GATEWAY_DEFAULTS.url),
  transcriptionModel: field(VOICE_GATEWAY_DEFAULTS.transcriptionModel),
  speechModel: field(VOICE_GATEWAY_DEFAULTS.speechModel),
  voice: field(VOICE_GATEWAY_DEFAULTS.voice),
  pauseMs: VoiceModePauseMs.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(VOICE_GATEWAY_DEFAULTS.pauseMs)),
  ),
  /** Sends sooner when the words already sound finished, judged on the environment itself. */
  smartListening: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(VOICE_GATEWAY_DEFAULTS.smartListening)),
  ),
  sensitivity: VoiceModeSensitivity.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(VOICE_GATEWAY_DEFAULTS.sensitivity)),
  ),
  /** Talking over a reply stops it, where the microphone does not hear the reply itself. */
  interruptByTalking: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(VOICE_GATEWAY_DEFAULTS.interruptByTalking)),
  ),
});
export type VoiceGatewaySettings = typeof VoiceGatewaySettings.Type;

export const VoiceGatewaySettingsPatch = Schema.Struct({
  url: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(512))),
  transcriptionModel: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(512))),
  speechModel: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(512))),
  voice: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(512))),
  pauseMs: Schema.optionalKey(VoiceModePauseMs),
  smartListening: Schema.optionalKey(Schema.Boolean),
  sensitivity: Schema.optionalKey(VoiceModeSensitivity),
  interruptByTalking: Schema.optionalKey(Schema.Boolean),
});

/** The base URL to call, or null when `value` is not a plain http(s) address. */
export function normalizeVoiceGatewayUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    // People paste the OpenAI base URL as often as the server's own address.
    const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
    return `${url.origin}${path}`;
  } catch {
    return null;
  }
}

const VOICE_GATEWAY_MAX_SPEECH_CHARS = 2000;
export const VoiceGatewaySpeechRequest = Schema.Struct({
  text: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(VOICE_GATEWAY_MAX_SPEECH_CHARS),
  ),
});

export class VoiceGatewayError extends Schema.TaggedError<VoiceGatewayError>()(
  "VoiceGatewayError",
  { reason: Schema.Literals(["not-configured", "rejected", "unreachable"]) },
  { httpApiStatus: 422 },
) {
  override get message() {
    switch (this.reason) {
      case "not-configured":
        return "Add your voice gateway in Settings → Voice.";
      case "rejected":
        return "The voice gateway refused the request. Check its models, voice and allowed caller.";
      case "unreachable":
        return "Couldn’t reach the voice gateway. Check its address in Settings → Voice.";
    }
  }
}

export const VoiceTurnResult = Schema.Struct({
  /** Chance, 0 to 1, that the speaker has finished. */
  complete: Schema.Finite,
});

export class VoiceTurnError extends Schema.TaggedError<VoiceTurnError>()(
  "VoiceTurnError",
  { reason: Schema.Literals(["missing-model", "download-failed", "unavailable"]) },
  { httpApiStatus: 422 },
) {
  override get message() {
    switch (this.reason) {
      case "missing-model":
        return "Turn smart listening off and on again to download its model.";
      case "download-failed":
        return "Couldn’t download the smart listening model. Try again later.";
      case "unavailable":
        return "Smart listening couldn’t run on this environment.";
    }
  }
}
