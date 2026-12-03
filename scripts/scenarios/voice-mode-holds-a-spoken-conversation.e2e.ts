/// <reference lib="dom" />
// @effect-diagnostics-next-line nodeBuiltinImport:off - a stand-in speech server the app calls over HTTP
import * as NodeHttp from "node:http";
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

const RATE = 24_000;
const SPOKEN = "What changed in the project?";

/** A WAV file holding a 440 Hz tone. */
function tone(seconds: number) {
  const samples = Math.round(RATE * seconds);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let at = 0; at < samples; at++)
    wav.writeInt16LE(Math.round(12_000 * Math.sin((at * 2 * Math.PI * 440) / RATE)), 44 + at * 2);
  return wav;
}

/** Answers like an OpenAI-style speech server and records what it was asked. */
async function startGateway() {
  const spoken: string[] = [];
  let transcriptions = 0;
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url === "/v1/audio/transcriptions") {
        transcriptions++;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ text: SPOKEN }));
      } else if (request.url === "/v1/audio/speech") {
        spoken.push(JSON.parse(Buffer.concat(chunks).toString("utf8")).input);
        response.setHeader("content-type", "audio/wav");
        response.end(tone(spoken.length > 1 ? 6 : 0.3));
      } else {
        response.statusCode = 404;
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No gateway port.");
  return {
    url: `http://127.0.0.1:${address.port}`,
    spoken,
    transcriptions: () => transcriptions,
    close: () => server.close(),
  };
}

test(
  "Voice mode sends what was said and reads the reply aloud",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const gateway = await startGateway();
    try {
      // A microphone the test can speak into.
      await browser.addInitScript(() => {
        const tracks: MediaStreamTrack[] = [];
        let context: AudioContext;
        let microphone: MediaStreamAudioDestinationNode;
        navigator.mediaDevices.getUserMedia = async () => {
          context = new AudioContext();
          microphone = context.createMediaStreamDestination();
          tracks.push(...microphone.stream.getTracks());
          for (const track of tracks) track.getSettings = () => ({ echoCancellation: true });
          return microphone.stream;
        };
        document.addEventListener("scenario-speak", (event) => {
          const speak = (buffer?: AudioBuffer) => {
            const source = buffer ? context.createBufferSource() : context.createOscillator();
            if (buffer && source instanceof AudioBufferSourceNode) source.buffer = buffer;
            const gain = context.createGain();
            gain.gain.value = 0.5;
            source.connect(gain).connect(microphone);
            source.start();
            if (!buffer) source.stop(context.currentTime + 1.5);
          };
          const recording = (event as CustomEvent<string>).detail;
          if (!recording) return speak();
          const bytes = Uint8Array.from(atob(recording), (char) => char.charCodeAt(0));
          void context.decodeAudioData(bytes.buffer).then(speak);
        });
        document.addEventListener("scenario-microphone", () => {
          document.documentElement.dataset.scenarioMicrophone = tracks
            .map((track) => track.readyState)
            .join();
        });
      });
      const project = await t3.project("demo");
      const thread = await t3.thread({ project, title: "Spoken", messages: ["Start"] });

      // Point the environment at the speech server the way a person does.
      await t3.open("/settings/voice");
      // A run by hand can use a real speech server.
      const url = process.env.T3_SCENARIO_VOICE_GATEWAY ?? gateway.url;
      const field = browser.locator('[aria-label="Voice gateway address"]');
      await field.fill(url);
      await browser.evaluate(() => (document.activeElement as HTMLElement).blur() ?? null);
      await screen.getByRole("button", "Test").tap();
      await expect(screen.getByText(/^Heard “/)).toBeVisible();
      await app.screenshot("settings");
      const tested = { spoken: gateway.spoken.length, transcriptions: gateway.transcriptions() };

      await t3.open(thread);
      await expect(screen.getByRole("button", "Turn on voice mode")).toBeVisible();
      await app.screenshot("idle");
      await screen.getByRole("button", "Turn on voice mode").tap();
      await expect(screen.getByText("Listening…")).toBeVisible();
      await app.screenshot("listening");
      const recording = process.env.T3_SCENARIO_VOICE_RECORDING ?? "";
      await browser.evaluate(
        (detail) => document.dispatchEvent(new CustomEvent("scenario-speak", { detail })),
        recording,
      );

      await expect(screen.getByText(process.env.T3_SCENARIO_VOICE_TEXT ?? SPOKEN)).toBeVisible();
      await expect(screen.getByText("Speaking…")).toBeVisible();
      await app.screenshot("speaking");
      if (url === gateway.url) {
        // Talking over the reply stops it and sends the next message.
        await browser.evaluate(() =>
          document.dispatchEvent(new CustomEvent("scenario-speak", { detail: "" })),
        );
        await expect(screen.getByText("Listening…")).toBeVisible();
        await app.screenshot("interrupted");
        await expect(screen.getByText("Speaking…")).toBeVisible();
      }
      await screen.getByRole("button", "Skip").tap();
      await expect(screen.getByText("Listening…")).toBeVisible();
      if (url === gateway.url) {
        expect(gateway.transcriptions() - tested.transcriptions).toBe(2);
        expect(gateway.spoken.length).toBeGreaterThan(tested.spoken);
      }

      await screen.getByRole("button", "Turn off voice mode").tap();
      await expect(screen.getByRole("button", "Turn on voice mode")).toBeVisible();
      const microphone = await browser.evaluate(() => {
        document.dispatchEvent(new Event("scenario-microphone"));
        return document.documentElement.dataset.scenarioMicrophone ?? "";
      });
      expect(microphone).toBe("ended");
    } finally {
      gateway.close();
    }
  },
);
