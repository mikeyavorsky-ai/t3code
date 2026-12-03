import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { normalizeVoiceGatewayUrl } from "@t3tools/contracts";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as VoiceGateway from "./VoiceGateway.ts";

const layer = VoiceGateway.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
);

it.effect("calls only the configured gateway, with its models and voice", () =>
  Effect.gen(function* () {
    const gateway = yield* VoiceGateway.VoiceGateway;
    const settings = yield* ServerSettings.ServerSettingsService;
    const upstream = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/transcriptions")
        ? Response.json({ text: " hello " })
        : new Response("RIFF....WAVE"),
    );
    const run = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    expect((yield* Effect.flip(run(gateway.speak("hi")))).reason).toBe("not-configured");
    expect(upstream).not.toHaveBeenCalled();

    yield* settings.updateSettings({ voiceGateway: { url: "100.73.3.29:8000/v1/" } });
    yield* settings.updateSettings({ voiceGateway: { voice: "bf_emma" } });
    expect(yield* run(gateway.transcribe(new Float32Array([0, 0.5])))).toBe("hello");
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe("http://100.73.3.29:8000/v1/audio/transcriptions");
    expect(init?.redirect).toBe("error");
    const form = init?.body;
    expect(form instanceof FormData && form.get("model")).toBe(
      "mlx-community/parakeet-tdt-0.6b-v3",
    );

    expect((yield* run(gateway.speak("hi"))).byteLength).toBe(12);
    const body = yield* Effect.promise(() => new Response(upstream.mock.calls[1]![1]?.body).json());
    expect(body).toMatchObject({ input: "hi", voice: "bf_emma", response_format: "wav" });

    upstream.mockResolvedValueOnce(new Response("denied", { status: 403 }));
    expect((yield* Effect.flip(run(gateway.speak("hi")))).reason).toBe("rejected");
    upstream.mockResolvedValueOnce(new Response("<html>"));
    expect((yield* Effect.flip(run(gateway.speak("hi")))).reason).toBe("rejected");
    upstream.mockRejectedValueOnce(new TypeError("offline"));
    expect((yield* Effect.flip(run(gateway.speak("hi")))).reason).toBe("unreachable");
  }).pipe(Effect.provide(layer)),
);

it("accepts only plain http addresses", () => {
  expect(normalizeVoiceGatewayUrl("https://host/base/v1")).toBe("https://host/base");
  for (const bad of ["", "file:///etc/passwd", "http://user:pw@host", "http://h/?q=1", "not a url"])
    expect(normalizeVoiceGatewayUrl(bad)).toBeNull();
});
