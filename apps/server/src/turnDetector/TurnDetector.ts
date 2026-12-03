// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- inference needs a killable child process outside the Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { VoiceTurnError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SpeechModelStore from "../speech/SpeechModelStore.ts";

/** Pipecat's Smart Turn v3.2 (BSD-2-Clause): judges from audio whether a speaker has finished. */
const SMART_TURN_MODEL = {
  id: "pipecat-ai/smart-turn-v3",
  revision: "f766f81d3cfdf7737ac64aad813d91bbfd56bf93",
  filename: "smart-turn-v3.2-cpu.onnx",
  size: 8_679_182,
  sha256: "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f",
};

const IDLE_MS = 5 * 60_000;
const START_OR_RUN_MS = 10_000;

type Reply = { readonly id: number; readonly complete: number };

/** One child process, started on first use and stopped when a conversation goes quiet. */
function createWorker() {
  let child: NodeChildProcess.ChildProcess | null = null;
  let nextId = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, PromiseWithResolvers<number>>();
  const stop = () => {
    clearTimeout(idle);
    const stopped = child;
    child = null;
    stopped?.kill();
    for (const { reject } of pending.values()) reject(new Error("The turn detector stopped."));
    pending.clear();
  };
  const start = (modelPath: string) => {
    const source = import.meta.url.endsWith(".ts");
    const worker = NodeChildProcess.fork(
      NodeURL.fileURLToPath(
        new URL(
          source ? "../turn-detector-worker.ts" : "./turn-detector-worker.mjs",
          import.meta.url,
        ),
      ),
      [modelPath],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        execArgv: source ? ["--experimental-strip-types"] : [],
        serialization: "advanced",
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );
    worker.on("message", ({ id, complete }: Reply) => {
      pending.get(id)?.resolve(complete);
      pending.delete(id);
    });
    const ended = () => {
      if (child === worker) stop();
    };
    worker.on("error", ended);
    worker.on("exit", ended);
    return worker;
  };
  return {
    stop,
    async run(modelPath: string, samples: Float32Array) {
      child ??= start(modelPath);
      clearTimeout(idle);
      idle = setTimeout(stop, IDLE_MS);
      idle.unref();
      const id = ++nextId;
      const reply = Promise.withResolvers<number>();
      pending.set(id, reply);
      const timeout = setTimeout(() => {
        if (pending.has(id)) stop();
      }, START_OR_RUN_MS);
      child.send({ id, samples }, (error) => {
        if (error) reply.reject(error);
      });
      try {
        return await reply.promise;
      } finally {
        clearTimeout(timeout);
        pending.delete(id);
      }
    },
  };
}

export class TurnDetector extends Context.Service<
  TurnDetector,
  {
    /** Downloads the pinned model once; only called when someone turns smart listening on. */
    readonly prepare: Effect.Effect<void, VoiceTurnError>;
    /** Chance, 0 to 1, that the speaker in these 16 kHz samples has finished. */
    readonly detect: (samples: Float32Array) => Effect.Effect<number, VoiceTurnError>;
  }
>()("t3/turnDetector/TurnDetector") {}

export const layer = Layer.effect(
  TurnDetector,
  Effect.gen(function* () {
    const store = yield* SpeechModelStore.SpeechModelStore;
    const worker = yield* Effect.acquireRelease(Effect.sync(createWorker), (each) =>
      Effect.sync(each.stop),
    );
    const prepare = store.installedPath(SMART_TURN_MODEL).pipe(
      Effect.flatMap((installed) => (installed ? Effect.void : store.download(SMART_TURN_MODEL))),
      Effect.asVoid,
      Effect.mapError(() => new VoiceTurnError({ reason: "download-failed" })),
      Effect.withSpan("TurnDetector.prepare"),
    );
    const detect = Effect.fn("TurnDetector.detect")(function* (samples: Float32Array) {
      const modelPath = yield* store.installedPath(SMART_TURN_MODEL);
      if (!modelPath) return yield* new VoiceTurnError({ reason: "missing-model" });
      return yield* Effect.tryPromise({
        try: () => worker.run(modelPath, samples),
        catch: () => new VoiceTurnError({ reason: "unavailable" }),
      });
    });
    return TurnDetector.of({ prepare, detect });
  }),
).pipe(Layer.provide(SpeechModelStore.layer));
