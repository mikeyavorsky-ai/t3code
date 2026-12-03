import { normalizeVoiceGatewayUrl, VoiceGatewayError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { encodeSpeechWav } from "@t3tools/shared/speech";

const Transcription = Schema.Struct({ text: Schema.String });
const unreachable = () => new VoiceGatewayError({ reason: "unreachable" });

/**
 * Proxies voice mode audio to the configured speech server. The gateway admits callers by
 * address, so phones reach it through the environment they are paired with.
 */
export class VoiceGateway extends Context.Service<
  VoiceGateway,
  {
    readonly transcribe: (samples: Float32Array) => Effect.Effect<string, VoiceGatewayError>;
    /** One WAV file holding `text` read aloud. */
    readonly speak: (text: string) => Effect.Effect<Uint8Array, VoiceGatewayError>;
  }
>()("t3/voiceGateway/VoiceGateway") {}

export const layer = Layer.effect(
  VoiceGateway,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const http = yield* HttpClient.HttpClient;
    const target = settings.getSettings.pipe(
      Effect.mapError(unreachable),
      Effect.flatMap(({ voiceGateway }) => {
        const base = normalizeVoiceGatewayUrl(voiceGateway.url);
        return base
          ? Effect.succeed({ ...voiceGateway, base })
          : Effect.fail(new VoiceGatewayError({ reason: "not-configured" }));
      }),
    );
    const post = Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest) {
      const response = yield* http.execute(request).pipe(
        // Audio never follows a redirect to another host.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(unreachable),
      );
      if (response.status < 200 || response.status >= 300)
        return yield* new VoiceGatewayError({ reason: "rejected" });
      return response;
    });
    const bounded = <A, R>(effect: Effect.Effect<A, VoiceGatewayError, R>) =>
      effect.pipe(
        Effect.timeoutOrElse({ duration: "1 minute", orElse: () => Effect.fail(unreachable()) }),
      );

    const transcribe = Effect.fn("VoiceGateway.transcribe")(function* (samples: Float32Array) {
      const { base, transcriptionModel } = yield* target;
      const form = new FormData();
      form.set("model", transcriptionModel);
      form.set("response_format", "json");
      form.set("file", new Blob([encodeSpeechWav(samples)], { type: "audio/wav" }), "voice.wav");
      const response = yield* post(
        HttpClientRequest.post(`${base}/v1/audio/transcriptions`).pipe(
          HttpClientRequest.bodyFormData(form),
        ),
      );
      const { text } = yield* HttpClientResponse.schemaBodyJson(Transcription)(response).pipe(
        Effect.mapError(() => new VoiceGatewayError({ reason: "rejected" })),
      );
      return text.trim();
    }, bounded);

    const speak = Effect.fn("VoiceGateway.speak")(function* (text: string) {
      const { base, speechModel, voice } = yield* target;
      const response = yield* post(
        HttpClientRequest.post(`${base}/v1/audio/speech`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            model: speechModel,
            input: text,
            voice,
            response_format: "wav",
            // MLX Audio streams raw chunks unless told not to.
            stream: false,
          }),
        ),
      );
      const audio = new Uint8Array(yield* response.arrayBuffer.pipe(Effect.mapError(unreachable)));
      if (Buffer.from(audio.subarray(0, 4)).toString("latin1") !== "RIFF")
        return yield* new VoiceGatewayError({ reason: "rejected" });
      return audio;
    }, bounded);

    return VoiceGateway.of({ transcribe, speak });
  }),
);
