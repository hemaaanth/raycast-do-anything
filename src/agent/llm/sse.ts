import { Readable } from "node:stream";
import { createInterface } from "node:readline";

export async function* streamText(url: string, headers: Record<string, string>, body: object, signal: AbortSignal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
    redirect: "error",
  });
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
      if (event.error || event.type === "error") throw new Error("The AI provider stopped the response.");
      if (event.type === "message_stop") return;
      const text = event.delta?.type === "text_delta" ? event.delta.text : event.choices?.[0]?.delta?.content;
      if (typeof text === "string" && text) yield text;
    }
    throw new Error("The AI response ended early. Try again.");
  } finally {
    lines.close();
    input.destroy();
  }
}
