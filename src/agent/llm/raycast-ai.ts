import { AI, environment } from "@raycast/api";
import { Readable } from "node:stream";
import type { StreamRequest } from "../types";
import { NoLLMError } from "./errors";

export async function* stream({ system, messages, signal }: StreamRequest): AsyncIterable<string> {
  if (!environment.canAccess(AI)) throw new NoLLMError("Enable Raycast AI or change AI Provider.");
  const output = new Readable({ objectMode: true, read() {} });
  const response = AI.ask(system + "\nConversation (JSON):\n" + JSON.stringify(messages), {
    signal,
    creativity: "none",
  });
  let received = false;
  response.on("data", (chunk) => {
    received = true;
    output.push(chunk);
  });
  response.then(
    (text) => {
      if (!received) output.push(text);
      output.push(null);
    },
    (error) => output.destroy(error),
  );
  yield* output;
}
