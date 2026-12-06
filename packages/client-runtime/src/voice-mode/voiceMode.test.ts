import type { VoiceModeSensitivity } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  speechSegments,
  UtteranceDetector,
  VoiceModeSession,
  type VoiceModeMessage,
  type VoiceModeThreadState,
} from "./index.ts";

const reply = (id: string, text: string, streaming = false, createdAt = 10): VoiceModeMessage => ({
  id,
  role: "assistant",
  text,
  streaming,
  createdAt,
});

const thread = (
  messages: ReadonlyArray<VoiceModeMessage>,
  state: Partial<VoiceModeThreadState> = {},
): VoiceModeThreadState => ({ messages, running: false, needsAttention: false, ...state });

function setup(
  options: {
    newThread?: boolean;
    sensitivity?: VoiceModeSensitivity;
    interruptByTalking?: boolean;
  } = {},
) {
  const sensitivity = options.sensitivity ?? "medium";
  type Listen = {
    resolve: (samples: Float32Array | null) => void;
    onHearing: (hearing: boolean) => void;
    onMicrophone: ((id: string) => void) | undefined;
  };
  let listens: Listen[] = [];
  const spoken: string[] = [];
  const submitted: string[] = [];
  let playing: PromiseWithResolvers<void> | null = null;
  const close = vi.fn();
  const onStopped = vi.fn<(error: unknown) => void>();
  const transcribe = vi.fn(async () => "hello there");
  const speak = vi.fn(async (text: string) => new TextEncoder().encode(text));
  const session = new VoiceModeSession({
    threadId: "thread",
    newThread: options.newThread ?? false,
    attentionNotice: "Look at the screen.",
    microphone: {
      open: async () => {},
      listen: ({ signal, finish, onHearing, onMicrophone, overPlayback }) =>
        new Promise((resolve) => {
          if (signal.aborted) return resolve(null);
          let hearing = false;
          const entry = {
            resolve,
            onHearing: (value: boolean) => {
              hearing = value;
              onHearing(value);
            },
            onMicrophone,
          };
          listens.push(entry);
          overPlayback?.onReady();
          signal.addEventListener("abort", () => resolve(null));
          finish?.addEventListener("abort", () => resolve(hearing ? new Float32Array(16) : null));
        }),
      close,
    },
    player: {
      play: async (wav, signal) => {
        spoken.push(new TextDecoder().decode(wav));
        playing = Promise.withResolvers<void>();
        signal.addEventListener("abort", () => playing?.resolve());
        await playing.promise;
      },
      close: () => {},
    },
    gateway: { transcribe, speak, detectTurn: async () => 1 },
    listening: () => ({
      pauseMs: 2_000,
      smartListening: false,
      sensitivity,
      interruptByTalking: options.interruptByTalking ?? false,
    }),
    onStopped,
  });
  const drafted: string[] = [];
  const detach = session.attachHost({
    submit: (text, { send }) => void (send ? submitted : drafted).push(text),
  });
  const running = session.run();
  return {
    session,
    spoken,
    submitted,
    drafted,
    transcribe,
    speak,
    close,
    onStopped,
    detach,
    running,
    microphone: () => listens.at(-1)!,
    listenCount: () => listens.length,
    finishPlaying: () => playing!.resolve(),
  };
}

describe("voice mode session", () => {
  it("submits each utterance and reads only new replies aloud", async () => {
    const test = setup();
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    test.session.observe(thread([reply("old", "Already there.")]));
    test.microphone().resolve(new Float32Array(16));
    await vi.waitFor(() => expect(test.submitted).toEqual(["hello there"]));

    test.session.observe(
      thread([reply("old", "Already there."), reply("new", "First. Sec", true, 11)]),
    );
    await vi.waitFor(() => expect(test.spoken).toEqual(["First."]));
    expect(test.session.getSnapshot().phase).toBe("speaking");
    test.session.observe(
      thread([reply("old", "Already there."), reply("new", "First. Second.", false, 11)]),
    );
    test.finishPlaying();
    await vi.waitFor(() => expect(test.spoken).toEqual(["First.", "Second."]));
    const before = test.listenCount();
    test.finishPlaying();
    // The microphone only reopens once the speaker is quiet.
    await vi.waitFor(() => expect(test.listenCount()).toBe(before + 1));
    test.session.stop();
    await test.running;
    expect(test.close).toHaveBeenCalledOnce();
  });

  it("lets someone finish talking before it reads a reply", async () => {
    const test = setup({ newThread: true });
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    test.microphone().onHearing(true);
    test.session.observe(thread([reply("a", "Done.")]));
    await Promise.resolve();
    expect(test.spoken).toEqual([]);
    test.microphone().resolve(new Float32Array(16));
    await vi.waitFor(() => expect(test.spoken).toEqual(["Done."]));
    expect(test.transcribe).toHaveBeenCalledOnce();
    test.session.stop();
    await test.running;
  });

  it("interrupting skips the rest of a reply, including text still to come", async () => {
    const test = setup({ newThread: true });
    test.session.observe(thread([reply("a", "One. Two. Thr", true)]));
    await vi.waitFor(() => expect(test.spoken).toEqual(["One."]));
    test.session.interrupt();
    await vi.waitFor(() => expect(test.session.getSnapshot().phase).toBe("listening"));
    test.session.observe(thread([reply("a", "One. Two. Three. Four.")]));
    test.session.observe(
      thread([reply("a", "One. Two. Three. Four."), reply("b", "Next.", false, 12)]),
    );
    await vi.waitFor(() => expect(test.spoken).toEqual(["One.", "Next."]));
    test.session.stop();
    await test.running;
  });

  it("closes the microphone while an approval or question is open", async () => {
    const test = setup({ newThread: true });
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    test.session.observe(thread([], { needsAttention: true }));
    await vi.waitFor(() => expect(test.spoken).toEqual(["Look at the screen."]));
    test.finishPlaying();
    await vi.waitFor(() => expect(test.session.getSnapshot().phase).toBe("attention"));
    const listens = test.listenCount();
    test.session.observe(thread([]));
    await vi.waitFor(() => expect(test.listenCount()).toBe(listens + 1));
    expect(test.submitted).toEqual([]);
    test.session.stop();
    await test.running;
  });

  it("holds what was said until an approval that opened meanwhile is answered", async () => {
    const test = setup({ newThread: true });
    const text = Promise.withResolvers<string>();
    test.transcribe.mockReturnValueOnce(text.promise);
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    test.microphone().resolve(new Float32Array(16));
    await vi.waitFor(() => expect(test.transcribe).toHaveBeenCalled());
    test.session.observe(thread([], { needsAttention: true }));
    text.resolve("do the next thing");
    await vi.waitFor(() => expect(test.spoken).toHaveLength(1));
    test.finishPlaying();
    expect(test.submitted).toEqual([]);
    test.session.observe(thread([]));
    await vi.waitFor(() => expect(test.submitted).toEqual(["do the next thing"]));
    test.session.stop();
    await test.running;
  });

  it("ignores older replies that load later", async () => {
    const test = setup();
    test.session.observe(thread([reply("b", "Recent.", false, 20)]));
    test.session.observe(
      thread([reply("a", "Ancient.", false, 5), reply("b", "Recent.", false, 20)]),
    );
    await vi.waitFor(() => expect(test.listenCount()).toBeGreaterThan(0));
    expect(test.speak).not.toHaveBeenCalled();
    test.session.stop();
    await test.running;
  });

  it("ends with the reason when the gateway fails, and sends nothing after stopping", async () => {
    const failed = setup();
    failed.transcribe.mockRejectedValueOnce(new Error("offline"));
    await vi.waitFor(() => expect(failed.listenCount()).toBe(1));
    failed.microphone().resolve(new Float32Array(16));
    await failed.running;
    expect(failed.onStopped).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "offline" }),
    );

    const stopped = setup();
    const text = Promise.withResolvers<string>();
    stopped.transcribe.mockReturnValueOnce(text.promise);
    await vi.waitFor(() => expect(stopped.listenCount()).toBe(1));
    stopped.microphone().resolve(new Float32Array(16));
    await vi.waitFor(() => expect(stopped.transcribe).toHaveBeenCalled());
    stopped.session.stop();
    text.resolve("too late");
    await stopped.running;
    expect(stopped.submitted).toEqual([]);
  });

  it("drafts what was already said after being turned off, then reads nothing aloud", async () => {
    const test = setup();
    const first = Promise.withResolvers<string>();
    test.transcribe.mockReturnValueOnce(first.promise);
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    test.microphone().resolve(new Float32Array(16));
    await vi.waitFor(() => expect(test.listenCount()).toBe(2));
    test.transcribe.mockResolvedValueOnce("and one more thing");
    test.microphone().onHearing(true);

    test.session.turnOff();
    expect(test.session.getSnapshot()).toMatchObject({ phase: "transcribing", turningOff: true });
    await vi.waitFor(() => expect(test.close).toHaveBeenCalled());
    test.session.observe(thread([reply("a", "A reply nobody hears.")]));
    expect(test.onStopped).not.toHaveBeenCalled();
    first.resolve("first thought");
    await test.running;

    expect(test.submitted).toEqual([]);
    expect(test.drafted).toEqual(["first thought", "and one more thing"]);
    expect(test.spoken).toEqual([]);
    expect(test.listenCount()).toBe(2);
    expect(test.onStopped).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it("survives its composer remounting but not its composer leaving", async () => {
    vi.useFakeTimers();
    try {
      const test = setup();
      test.detach();
      await vi.advanceTimersByTimeAsync(1_000);
      const detach = test.session.attachHost({ submit: () => {} });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(test.onStopped).not.toHaveBeenCalled();
      detach();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(test.onStopped).toHaveBeenCalledExactlyOnceWith(undefined);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("talking over a reply", () => {
  const start = async () => {
    const test = setup({ newThread: true, interruptByTalking: true });
    test.session.observe(thread([reply("a", "The tests all pass now. Anything else to do?")]));
    await vi.waitFor(() => expect(test.spoken).toEqual(["The tests all pass now."]));
    test.microphone().onHearing(true);
    await vi.waitFor(() => expect(test.session.getSnapshot().phase).toBe("hearing"));
    return test;
  };

  it("is cut short by turning off, drafting what was said so far", async () => {
    const test = await start();
    test.session.turnOff();
    await test.running;
    expect(test.drafted).toEqual(["hello there"]);
    expect(test.spoken).toEqual(["The tests all pass now."]);
  });

  it("stops it, skips the rest, and sends what was said", async () => {
    const test = await start();
    test.microphone().resolve(new Float32Array(16));
    await vi.waitFor(() => expect(test.submitted).toEqual(["hello there"]));
    await vi.waitFor(() => expect(test.session.getSnapshot().phase).toBe("listening"));
    expect(test.spoken).toEqual(["The tests all pass now."]);
    test.session.stop();
    await test.running;
  });

  it("resumes the sentence when nothing was said, or the microphone heard the reply", async () => {
    for (const heard of ["", "the tests all pass now"]) {
      const test = await start();
      test.transcribe.mockResolvedValueOnce(heard);
      test.microphone().resolve(new Float32Array(16));
      await vi.waitFor(() =>
        expect(test.spoken).toEqual(["The tests all pass now.", "The tests all pass now."]),
      );
      expect(test.submitted).toEqual([]);
      test.session.stop();
      await test.running;
    }
  });

  it("closes the microphone with the reply when nobody talks", async () => {
    const test = setup({ newThread: true, interruptByTalking: true });
    test.session.observe(thread([reply("a", "Done.")]));
    await vi.waitFor(() => expect(test.spoken).toEqual(["Done."]));
    const during = test.listenCount();
    test.finishPlaying();
    await vi.waitFor(() => expect(test.listenCount()).toBe(during + 1));
    expect(test.transcribe).not.toHaveBeenCalled();
    test.session.stop();
    await test.running;
  });
});

describe("a quieter voice", () => {
  const voice = (amplitude: number) =>
    Float32Array.from({ length: 32_000 }, (_, at) =>
      at < 16_000 ? amplitude * Math.sin(at / 4) : 0,
    );
  const say = async (test: ReturnType<typeof setup>, amplitude: number, microphone?: string) => {
    const before = test.listenCount();
    if (microphone) test.microphone().onMicrophone?.(microphone);
    test.microphone().onHearing(true);
    test.microphone().resolve(voice(amplitude));
    await vi.waitFor(() => expect(test.listenCount()).toBe(before + 1));
    await vi.waitFor(() => expect(test.session.getSnapshot().phase).not.toBe("transcribing"));
  };

  it("is not transcribed or sent, and speaking up works again", async () => {
    const test = setup();
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    await say(test, 0.3);
    await say(test, 0.03);
    expect(test.transcribe).toHaveBeenCalledOnce();
    expect(test.session.getSnapshot().phase).toBe("ignored");
    await say(test, 0.15);
    expect(test.submitted).toHaveLength(2);
    expect(test.session.getSnapshot().phase).toBe("listening");
    test.session.stop();
    await test.running;
  });

  it("is sent after switching to a quieter microphone", async () => {
    const test = setup();
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    await say(test, 0.3, "iphone");
    await say(test, 0.03, "airpods");
    expect(test.submitted).toHaveLength(2);
    await say(test, 0.03, "airpods");
    expect(test.submitted).toHaveLength(3);
    test.session.stop();
    await test.running;
  });

  it("is sent at high sensitivity", async () => {
    const test = setup({ sensitivity: "high" });
    await vi.waitFor(() => expect(test.listenCount()).toBe(1));
    await say(test, 0.3);
    await say(test, 0.005);
    expect(test.submitted).toHaveLength(2);
    test.session.stop();
    await test.running;
  });
});

describe("speechSegments", () => {
  it("reads prose and leaves out markup, code and tables", () => {
    expect(
      speechSegments(
        [
          "## Done",
          "I fixed **the bug** in `auth_flow.ts`. See [the docs](https://x.y/z).",
          "- one_two *item*",
          "```ts",
          "const x = 1;",
          "```",
          "| a | b |",
          "---",
          "Visit https://example.com now",
        ].join("\n"),
      ),
    ).toEqual([
      "Done",
      "I fixed the bug in auth_flow.ts.",
      "See the docs.",
      "one_two item",
      "Visit link now",
    ]);
  });

  it("never changes earlier segments as a reply streams in", () => {
    const text =
      "Start **bold. Still bold** here. [Link](https://a.b/c) ends.\n```\ncode. More.\n```\n1. Item one. " +
      "word ".repeat(120) +
      "\nEnd.";
    const final = speechSegments(text);
    for (let length = 1; length <= text.length; length++) {
      const partial = speechSegments(text.slice(0, length)).slice(0, -1);
      expect(final.slice(0, partial.length)).toEqual(partial);
    }
    expect(Math.max(...final.map((segment) => segment.length))).toBeLessThanOrEqual(240);
  });
});

describe("UtteranceDetector", () => {
  const feed = (detector: UtteranceDetector, db: number, ms: number) => {
    const events: string[] = [];
    for (let at = 0; at < ms; at += 50) {
      const event = detector.push(db, 50);
      if (event !== "none") events.push(event);
    }
    return events;
  };

  it("finds an utterance between silences in quiet and noisy rooms", () => {
    for (const noise of [-70, -45]) {
      const detector = new UtteranceDetector(900, -50);
      expect(feed(detector, noise, 6_000)).toEqual([]);
      expect(feed(detector, -22, 1_200)).toEqual(["started"]);
      expect(detector.speechStartMs).toBe(6_000);
      expect(feed(detector, noise, 500)).toEqual(["paused"]);
      expect(feed(detector, -22, 400)).toEqual([]);
      expect(feed(detector, noise, 900)).toEqual(["paused", "ended"]);
    }
  });

  it("ignores a voice below the quietest level it was given", () => {
    for (const [level, events] of [
      [-45, []],
      [-38, ["started"]],
    ] as const) {
      const detector = new UtteranceDetector(900, -42);
      feed(detector, -70, 6_000);
      expect(feed(detector, level, 1_000)).toEqual(events);
    }
  });

  it("ignores a click and discards a cough", () => {
    const detector = new UtteranceDetector(900, -50);
    feed(detector, -60, 2_000);
    expect(feed(detector, -15, 100)).toEqual([]);
    expect(feed(detector, -60, 2_000)).toEqual([]);
    expect([...feed(detector, -15, 200), ...feed(detector, -60, 1_000)]).toEqual([
      "started",
      "discarded",
    ]);
  });
});
