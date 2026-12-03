import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { bodyLimit } from "../speech/http.ts";
import { decodeSpeechPcm } from "../speech/SpeechService.ts";
import * as TurnDetector from "../turnDetector/TurnDetector.ts";
import * as VoiceGateway from "./VoiceGateway.ts";

export const voiceGatewayHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "voiceGateway",
  Effect.fnUntraced(function* (handlers) {
    const gateway = yield* VoiceGateway.VoiceGateway;
    const turns = yield* TurnDetector.TurnDetector;
    const guard = Effect.fnUntraced(function* (
      endpoint: string,
      scope: AuthEnvironmentScope = AuthOrchestrationOperateScope,
    ) {
      yield* annotateEnvironmentRequest(endpoint);
      yield* requireEnvironmentScope(scope);
    });
    const decode = (payload: Uint8Array) =>
      Effect.try({
        try: () => decodeSpeechPcm(payload),
        catch: () => "invalid" as const,
      }).pipe(Effect.catch(() => failEnvironmentInvalidRequest("invalid_audio")));
    return handlers
      .handle(
        "gatewayTranscribe",
        Effect.fn("environment.voiceGateway.transcribe")(function* (args) {
          yield* guard(args.endpoint.name);
          const samples = yield* decode(args.payload);
          return { text: yield* gateway.transcribe(samples) };
        }),
      )
      .handle(
        "prepareTurnModel",
        Effect.fn("environment.voiceGateway.prepareTurnModel")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          yield* turns.prepare;
        }),
      )
      .handle(
        "detectTurn",
        Effect.fn("environment.voiceGateway.detectTurn")(function* (args) {
          yield* guard(args.endpoint.name);
          const samples = yield* decode(args.payload);
          return { complete: yield* turns.detect(samples) };
        }),
      )
      .handle(
        "gatewaySpeak",
        Effect.fn("environment.voiceGateway.speak")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* gateway.speak(args.payload.text);
        }),
      );
  }),
).pipe(Layer.provide(bodyLimit), Layer.provide(TurnDetector.layer));
