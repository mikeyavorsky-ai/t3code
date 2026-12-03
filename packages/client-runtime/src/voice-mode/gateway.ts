import { VoiceGatewayError, VoiceTurnError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { PreparedConnection } from "../connection/model.ts";
import { environmentVoiceRequest } from "../voice-input/environment.ts";
import { VoiceTranscriptionError } from "../voice-input/transcription.ts";

const TIMEOUT_MS = 70_000;
const isGatewayError = Schema.is(Schema.Union([VoiceGatewayError, VoiceTurnError]));

const explain = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((error) =>
      "cause" in error && isGatewayError(error.cause)
        ? new VoiceTranscriptionError({ code: "unavailable", message: error.cause.message })
        : error,
    ),
  );

export const transcribeWithVoiceGateway = (prepared: PreparedConnection, samples: Float32Array) =>
  explain(
    environmentVoiceRequest({
      group: "voiceGateway",
      prepared,
      method: "POST",
      timeoutMs: TIMEOUT_MS,
      path: (urls) => urls.gatewayTranscribe(),
      run: ({ client, headers }) =>
        client.gatewayTranscribe({
          headers,
          payload: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
        }),
    }),
  ).pipe(Effect.map(({ text }) => text));

export const speakWithVoiceGateway = (prepared: PreparedConnection, text: string) =>
  explain(
    environmentVoiceRequest({
      group: "voiceGateway",
      prepared,
      method: "POST",
      timeoutMs: TIMEOUT_MS,
      path: (urls) => urls.gatewaySpeak(),
      run: ({ client, headers }) => client.gatewaySpeak({ headers, payload: { text } }),
    }),
  );

/** Too late an answer is no answer: the plain pause has ended the turn by then. */
const TURN_TIMEOUT_MS = 5_000;

export const detectVoiceTurn = (prepared: PreparedConnection, samples: Float32Array) =>
  explain(
    environmentVoiceRequest({
      group: "voiceGateway",
      prepared,
      method: "POST",
      timeoutMs: TURN_TIMEOUT_MS,
      path: (urls) => urls.detectTurn(),
      run: ({ client, headers }) =>
        client.detectTurn({
          headers,
          payload: new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
        }),
    }),
  ).pipe(Effect.map(({ complete }) => complete));

/** Downloads the smart listening model on the environment; a no-op once it is there. */
export const prepareVoiceTurnModel = (prepared: PreparedConnection) =>
  explain(
    environmentVoiceRequest({
      group: "voiceGateway",
      prepared,
      method: "POST",
      timeoutMs: 5 * 60_000,
      path: (urls) => urls.prepareTurnModel(),
      run: ({ client, headers }) => client.prepareTurnModel({ headers }),
    }),
  );
