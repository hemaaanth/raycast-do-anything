import type { LLM } from "../types";
import { streamText } from "./sse";

export function openAICompatible(key: string, baseUrl = "https://api.openai.com/v1", model = "gpt-4.1-mini"): LLM {
  const url = new URL(baseUrl.replace(/\/+$/, "") + "/chat/completions");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    throw new Error("Use an HTTPS OpenAI Base URL or a local server.");
  return {
    stream: ({ system, messages, signal }) =>
      streamText(
        url.href,
        { Authorization: "Bearer " + key },
        { messages: [{ role: "system", content: system }, ...messages], model },
        signal,
      ),
  };
}
