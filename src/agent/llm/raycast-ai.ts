import { AI, environment } from "@raycast/api";
import { Readable } from "node:stream";
import type { StreamRequest } from "../types";
import { NoLLMError, ProviderError } from "./errors";

function providerError(error: unknown) {
  const info = error as { status?: number; statusCode?: number; code?: string; message?: string } | null;
  const status = Number(info?.status ?? info?.statusCode ?? info?.code);
  if (status === 401 || status === 403) return new ProviderError("AUTH");
  if (status === 429) return new ProviderError("RATE_LIMITED");
  if (status >= 500) return new ProviderError("PROVIDER_DOWN");
  const reason = String(info?.code ?? "") + " " + String(info?.message ?? error);
  if (/\b(401|403|auth|unauthorized|forbidden|authentication[ _-](failed|error)|invalid api key)\b/i.test(reason))
    return new ProviderError("AUTH");
  if (/\b429\b|rate[ _-]?limit|too many requests/i.test(reason)) return new ProviderError("RATE_LIMITED");
  return new ProviderError("PROVIDER_DOWN");
}

export async function* stream({ system, messages, signal }: StreamRequest): AsyncIterable<string> {
  if (!environment.canAccess(AI)) throw new NoLLMError("Enable Raycast AI or change AI Provider.");
  const output = new Readable({ objectMode: true, read() {} });
  try {
    const response = AI.ask(system + "\nConversation (JSON):\n" + JSON.stringify(messages), {
      signal,
      creativity: "none",
    });
    let received = false;
    response.on?.("data", (chunk) => {
      received = true;
      output.push(chunk);
    });
    response.then(
      (text) => {
        if (!received) output.push(text);
        output.push(null);
      },
      (error) => output.destroy(providerError(error)),
    );
    yield* output;
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof ProviderError ? error : providerError(error);
  }
}
