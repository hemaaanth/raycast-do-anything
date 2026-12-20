import { ProviderError } from "./errors";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";

export async function* streamText(url: string, headers: Record<string, string>, body: object, signal: AbortSignal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
    redirect: "error",
  }).catch(() => {
    signal.throwIfAborted();
    throw new ProviderError("PROVIDER_DOWN");
  });
  if (response.status === 401 || response.status === 403) throw new ProviderError("AUTH");
  if (response.status === 429) throw new ProviderError("RATE_LIMITED");
  if (response.status >= 500) throw new ProviderError("PROVIDER_DOWN");
  if (!response.ok || !response.body)
    throw new Error(`AI request failed (HTTP ${response.status}). Check your provider, key and model.`);
  const input = Readable.from(response.body);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let data: string[] = [];
  try {
    for await (const line of lines) {
      signal.throwIfAborted();
      if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      if (line || !data.length) continue;
      const payload = data.join("\n");
      data = [];
      if (payload === "[DONE]") return;
      const event = JSON.parse(payload);
      if (event.error || event.type === "error") throw new ProviderError("PROVIDER_DOWN");
      if (event.type === "message_stop") return;
      const text = event.delta?.type === "text_delta" ? event.delta.text : event.choices?.[0]?.delta?.content;
      if (typeof text === "string" && text) yield text;
    }
  } catch {
    signal.throwIfAborted();
    throw new ProviderError("PROVIDER_DOWN");
  } finally {
    lines.close();
    input.destroy();
  }
  throw new ProviderError("PROVIDER_DOWN");
}
