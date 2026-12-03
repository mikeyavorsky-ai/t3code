// @effect-diagnostics nodeBuiltinImport:off -- a killable child process that only runs inference
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as ort from "onnxruntime-web/wasm";

import { TURN_FRAMES, TURN_MELS, turnLogMel } from "./turnDetector/logMel.ts";

const modelPath = process.argv[2]!;
// The build copies the runtime beside this file; from source it is the installed package's.
const wasmPath = import.meta.url.endsWith(".ts")
  ? NodeModule.createRequire(import.meta.url)
      .resolve("onnxruntime-web/wasm")
      .replace(/[^/\\]+$/, "ort-wasm-simd-threaded.wasm")
  : NodeURL.fileURLToPath(new URL("./turn-detector.wasm", import.meta.url));

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmBinary = NodeFS.readFileSync(wasmPath);
const session = await ort.InferenceSession.create(NodeFS.readFileSync(modelPath), {
  executionProviders: ["wasm"],
});

let queue = Promise.resolve();
process.on("message", ({ id, samples }: { id: number; samples: Float32Array }) => {
  queue = queue.then(async () => {
    const input = new ort.Tensor("float32", turnLogMel(samples), [1, TURN_MELS, TURN_FRAMES]);
    const output = await session.run({ input_features: input });
    process.send?.({ id, complete: Number(output.logits!.data[0]) });
  });
});
process.on("disconnect", () => process.exit(0));
