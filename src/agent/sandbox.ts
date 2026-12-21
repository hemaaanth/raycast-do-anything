import { on } from "node:events";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { ToolInput } from "../core/contracts";

// This source runs wholly inside the context. Never pass in a host callback,
// promise, exception or object, even for a failed request. Only JSON text crosses.
const mailbox = String.raw`
const bridge = (() => {
  const parse = JSON.parse, encode = JSON.stringify;
  const pending = [];
  let result, sequence = 0;
  const monid = Object.freeze({
    run(tool, input) {
      return new Promise((resolve, reject) => {
        if (++sequence > 6) throw new Error("Too many script calls.");
        const wire = encode({type:"call", tool, input});
        pending.push({wire, resolve, reject});
      });
    }
  });
  function fail(error) {
    const message = typeof error?.message === "string" ? error.message : "Script failed.";
    result = encode({type:"error", message:message.slice(0, 200)});
  }
  program(monid).then(value => {
    if (value === undefined) throw new Error("Return a JSON value.");
    result = encode({type:"result", value});
  }).catch(fail);
  return Object.freeze({
    next() {
      if (result !== undefined) return result;
      if (pending.length) return pending[0].wire;
      return encode({type:"error", message:"The script stalled without a tool call."});
    },
    reply(wire) {
      const response = parse(wire);
      const item = pending.shift();
      if ("error" in response) item.reject(new Error(response.error));
      else item.resolve(response.data);
    }
  });
})();
`;

// Keep the worker bootstrap independent of the extension bundle's file layout.
// A separate isolate bounds the heap and lets the parent stop a stalled context.
const bootstrap = String.raw`
"use strict";
const vm = require("node:vm");
const { workerData, parentPort } = require("node:worker_threads");
const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
  codeGeneration: {strings:false, wasm:false},
  microtaskMode: "afterEvaluate"
});
function evaluate(source) {
  return vm.runInContext(source, context, { timeout:1000, displayErrors:false });
}
function tick(source) {
  try {
    evaluate(source);
    const wire = evaluate("bridge.next()");
    if (typeof wire !== "string" || wire.length > 1048576) throw new Error();
    parentPort.postMessage(wire);
  } catch {
    parentPort.postMessage('{"type":"error","message":"The script failed or exceeded the one-second CPU limit."}');
  }
}
parentPort.on("message", wire => tick("void bridge.reply(" + JSON.stringify(wire) + ")"));
evaluate('for (const key of Object.getOwnPropertyNames(globalThis)) {' +
  'if (/^(console|WebAssembly|Atomics|SharedArrayBuffer|ArrayBuffer|DataView|FinalizationRegistry|WeakRef|(?:Uint|Int|BigInt|BigUint|Float)\\d+(?:Clamped)?Array)$/.test(key)) delete globalThis[key]; }');
tick('const program = (async function(monid) { "use strict";\n' + workerData.body + '\n});\n' + workerData.mailbox);
`;

const message = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("call"),
    tool: z.string().min(1).max(512),
    input: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({ type: z.literal("result"), value: z.json() }),
  z.strictObject({ type: z.literal("error"), message: z.string().max(200) }),
]);

type Call = { tool: string; input: ToolInput };
type Reply = { data: unknown } | { error: string };

export const scriptDeadlineMs = 90_000;

export async function* sandbox(body: string, signal: AbortSignal): AsyncGenerator<Call, unknown, Reply> {
  signal.throwIfAborted();
  // Do not let Node create a dynamic-import rejection in the host realm.
  if (/\bimport\b/u.test(body)) throw new Error("Scripts cannot import modules.");
  const worker = new Worker(bootstrap, {
    eval: true,
    workerData: { body, mailbox },
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
  });
  const stop = () => {
    void worker.terminate();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    let calls = 0;
    for await (const [wire] of on(worker, "message", { signal, close: ["exit"] })) {
      signal.throwIfAborted();
      if (typeof wire !== "string" || wire.length > 1_048_576) break;
      const parsed = message.safeParse(JSON.parse(wire));
      if (!parsed.success) throw new Error("Invalid script result or tool input.");
      const item = parsed.data;
      if (item.type === "result") return item.value;
      if (item.type === "error") throw new Error(item.message);
      if (++calls > 6) throw new Error("Too many script calls.");
      const reply = yield { tool: item.tool, input: item.input };
      signal.throwIfAborted();
      worker.postMessage(JSON.stringify(reply));
    }
    throw new Error("The script worker stopped.");
  } finally {
    signal.removeEventListener("abort", stop);
    await worker.terminate();
  }
}
