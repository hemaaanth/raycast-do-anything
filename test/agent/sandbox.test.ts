import { expect, it } from "vitest";
import { sandbox } from "../../src/agent/sandbox";

const run = (body: string) => sandbox(body, AbortSignal.timeout(5000));
const call = 'monid.run("provider/read", {})';

it("keeps host globals, module loading, timers and generated code out of the context", async () => {
  const script = run(
    "return [typeof process,typeof require,typeof console,typeof setTimeout,typeof fetch,typeof Buffer,typeof SharedArrayBuffer,typeof Uint8Array];",
  );
  expect(await script.next()).toEqual({ done: true, value: Array(8).fill("undefined") });
  await expect(run('return await import("node:process")').next()).rejects.toThrow(/import/);
});

it.each([
  'this.constructor.constructor("return process")()',
  'globalThis.constructor.constructor("return process")()',
  'monid.run.constructor("return process")()',
  call + '.constructor.constructor("return process")()',
  'Function("return process")()',
])("cannot reach process with %s", async (attempt) => {
  const script = run("return (" + attempt + ").version;");
  await expect(script.next()).rejects.toThrow(/undefined|Code generation/);
});

it.each([false, true])("keeps results and thrown errors inside the VM (failure %s)", async (failure) => {
  const script = run(
    "let value; try {value = await " +
      call +
      '} catch (err) {value=err} return value.constructor.constructor("return process")().version;',
  );
  expect((await script.next()).done).toBe(false);
  await expect(script.next(failure ? { error: "Rejected" } : { data: { rows: [] } })).rejects.toThrow(
    /Code generation/,
  );
});

it("delivers only JSON and services concurrent promises in order", async () => {
  const script = run("return await Promise.all([" + call + "," + call + "]);");
  expect((await script.next()).done).toBe(false);
  expect((await script.next({ data: "a" })).done).toBe(false);
  expect(await script.next({ data: "b" })).toEqual({ done: true, value: ["a", "b"] });
});

it("interrupts synchronous code even after an await", async () => {
  const script = run("await " + call + "; while (true) {}");
  await script.next();
  await expect(script.next({ data: null })).rejects.toThrow(/limit/);
});

it("honors the wall deadline without waiting for the synchronous limit", async () => {
  const script = sandbox("while (true) {}", AbortSignal.timeout(100));
  await expect(script.next()).rejects.toThrow(/abort/i);
});
